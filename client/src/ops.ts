/** Deterministic, per-client unique operation ids: <clientId>:<counter>. */

function clientId(): string {
  let id = localStorage.getItem('ideagraph.clientId');
  if (!id) {
    id = (crypto.randomUUID ? crypto.randomUUID() : `c${Math.random().toString(36).slice(2)}`);
    localStorage.setItem('ideagraph.clientId', id);
  }
  return id;
}

let counter = 0;
export function generateOpId(): string {
  counter += 1;
  return `${clientId()}:${counter}`;
}
