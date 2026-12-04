/**
 * Decouples services from Socket.IO: server.ts registers the real emitter,
 * tests and scripts can run without a socket server.
 */
type Emitter = (event: string, payload: unknown) => void;
let emitter: Emitter = () => undefined;
export function setEmitter(fn: Emitter) {
  emitter = fn;
}
export function emit(event: string, payload: unknown) {
  emitter(event, payload);
}
