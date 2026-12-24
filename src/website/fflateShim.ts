// Lightweight shim replacing fflate in the standalone Netlify website build.
// NB1/NB2 handshake uses native browser CompressionStream/DecompressionStream instead.
export function deflateSync(_data: Uint8Array, _opts?: unknown): Uint8Array {
  throw new Error('fflate is excluded from the standalone website build');
}

export function inflateSync(_data: Uint8Array): Uint8Array {
  throw new Error('fflate is excluded from the standalone website build');
}

export function zipSync(): Uint8Array {
  throw new Error('ZIP builder is excluded from the standalone website build');
}

export function strToU8(str: string): Uint8Array {
  return new TextEncoder().encode(str);
}
