// Job payloads on the wire: a JSON body, base64 so it survives the queue.

export function enqueue(job) {
  return new Buffer(JSON.stringify(job), "utf8").toString("base64");
}

export function dequeue(message) {
  return JSON.parse(new Buffer(message, "base64").toString("utf8"));
}

export function sizeOf(job) {
  return new Buffer(JSON.stringify(job)).length;
}
