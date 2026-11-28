import { keccak256, toUtf8Bytes } from "ethers";

/**
 * Exact mirror of shared/hash.js so frontend, coordinator, and node workers
 * produce byte-for-byte identical prompt and output hashes.
 */
export function normalize(text: string): string {
  return text
    .replace(/\r\n/g, "\n")
    .split("\n")
    .map((line) => line.replace(/[ \t]+$/g, ""))
    .join("\n")
    .trim()
    .normalize("NFC");
}

export function hashText(text: string): string {
  return keccak256(toUtf8Bytes(normalize(text)));
}
