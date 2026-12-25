// Minimal WebSocket server side (RFC 6455) on node built-ins, so the demo keeps zero npm dependencies.
import crypto from 'node:crypto';
import { EventEmitter } from 'node:events';

const GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
const MAX_MESSAGE = 1024 * 1024;

export function acceptWebSocket(req, socket, head) {
  const key = req.headers['sec-websocket-key'];
  if (String(req.headers.upgrade || '').toLowerCase() !== 'websocket' || !key || req.headers['sec-websocket-version'] !== '13') {
    rejectUpgrade(socket, 400, 'Bad Request'); return null;
  }
  const accept = crypto.createHash('sha1').update(key + GUID).digest('base64');
  socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
  socket.setNoDelay(true); socket.setTimeout(0);
  return new WsConnection(socket, head);
}
export function rejectUpgrade(socket, status, text) {
  socket.end(`HTTP/1.1 ${status} ${text}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
}

// Events: 'message' (string for text frames, Buffer for binary frames), 'close'.
class WsConnection extends EventEmitter {
  constructor(socket, head) {
    super();
    this.socket = socket; this.open = true; this.buf = Buffer.alloc(0); this.parts = []; this.partsLen = 0; this.partOp = 0;
    socket.on('data', (d) => this.#onData(d));
    socket.on('error', () => this.#closed());
    socket.on('close', () => this.#closed());
    socket.on('end', () => { socket.end(); this.#closed(); });
    if (head?.length) queueMicrotask(() => this.#onData(head));
  }
  #closed() { if (!this.open) return; this.open = false; this.emit('close'); }
  #frame(op, payload) {
    if (!this.open || this.socket.destroyed) return;
    const n = payload.length;
    let h;
    if (n < 126) h = Buffer.from([0x80 | op, n]);
    else if (n < 65536) { h = Buffer.alloc(4); h[0] = 0x80 | op; h[1] = 126; h.writeUInt16BE(n, 2); }
    else { h = Buffer.alloc(10); h[0] = 0x80 | op; h[1] = 127; h.writeBigUInt64BE(BigInt(n), 2); }
    this.socket.write(Buffer.concat([h, payload]));
  }
  send(data) { if (typeof data === 'string') this.#frame(1, Buffer.from(data)); else this.#frame(2, data); }
  close(code = 1000, reason = '') {
    if (!this.open) return;
    const r = Buffer.from(reason).subarray(0, 120); const p = Buffer.alloc(2 + r.length);
    p.writeUInt16BE(code, 0); r.copy(p, 2);
    this.#frame(8, p); this.socket.end(); this.#closed();
  }
  #onData(d) {
    if (!this.open) return;
    this.buf = this.buf.length ? Buffer.concat([this.buf, d]) : d;
    while (this.open && this.buf.length >= 2) {
      const b0 = this.buf[0], b1 = this.buf[1], op = b0 & 15, fin = Boolean(b0 & 0x80);
      let len = b1 & 127, off = 2;
      if (len === 126) { if (this.buf.length < 4) return; len = this.buf.readUInt16BE(2); off = 4; }
      else if (len === 127) { if (this.buf.length < 10) return; len = Number(this.buf.readBigUInt64BE(2)); off = 10; }
      if (!(b1 & 0x80) || (b0 & 0x70)) return this.close(1002, 'protocol error'); // clients must mask
      if (len > MAX_MESSAGE) return this.close(1009, 'message too big');
      if (this.buf.length < off + 4 + len) return;
      const mask = this.buf.subarray(off, off + 4);
      const payload = Buffer.from(this.buf.subarray(off + 4, off + 4 + len));
      for (let i = 0; i < len; i++) payload[i] ^= mask[i & 3];
      this.buf = this.buf.subarray(off + 4 + len);
      if (op === 8) { this.close(1000); return; }
      if (op === 9) { this.#frame(10, payload); continue; }
      if (op === 10) continue;
      if (op === 1 || op === 2) { this.parts = []; this.partsLen = 0; this.partOp = op; }
      else if (op !== 0 || !this.partOp) return this.close(1002, 'protocol error');
      this.parts.push(payload); this.partsLen += len;
      if (this.partsLen > MAX_MESSAGE) return this.close(1009, 'message too big');
      if (fin) {
        const full = Buffer.concat(this.parts); const text = this.partOp === 1; this.parts = []; this.partOp = 0;
        this.emit('message', text ? full.toString('utf8') : full);
      }
    }
  }
}
