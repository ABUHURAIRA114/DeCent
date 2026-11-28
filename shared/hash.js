import { keccak256, toUtf8Bytes } from "ethers";

/**
 * Normalize text consistently across coordinator, node worker, and frontend:
 * - Convert CRLF (\r\n) to LF (\n)
 * - Collapse trailing whitespace on each line
 * - Trim leading/trailing whitespace on the whole text
 * - Unicode NFC normalize
 */
export function normalize(text) {
  if (typeof text !== "string") {
    throw new TypeError("normalize expected a string");
  }
  return text
    .replace(/\r\n/g, "\n")
    .split("\n")
    .map((line) => line.replace(/[ \t]+$/g, ""))
    .join("\n")
    .trim()
    .normalize("NFC");
}

/**
 * Compute keccak256 of the UTF-8 bytes of normalize(text), as 0x-prefixed bytes32 hex.
 */
export function hashText(text) {
  return keccak256(toUtf8Bytes(normalize(text)));
}
