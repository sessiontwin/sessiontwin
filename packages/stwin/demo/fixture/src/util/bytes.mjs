// Byte helpers.

export function utf8(text) {
  return new Buffer(text, "utf8");
}

export function hex(bytes) {
  return new Buffer(bytes).toString("hex");
}

export function fromBase64(text) {
  return new Buffer(text, "base64");
}
