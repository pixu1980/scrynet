/** Remove C0/C1 control characters and DEL from untrusted text. */
export function stripControlChars(value: string): string {
  let out = "";
  for (const char of value) {
    const code = char.codePointAt(0) ?? 0;
    if (code <= 0x1f || code === 0x7f || (code >= 0x80 && code <= 0x9f)) {
      continue;
    }
    out += char;
  }
  return out;
}

/**
 * Strip C0/C1/DEL control characters while keeping layout whitespace
 * (tab, LF, CR) so extracted HTML and code blocks keep line breaks.
 */
export function stripControlCharsPreserveLayout(value: string): string {
  let out = "";
  for (const char of value) {
    const code = char.codePointAt(0) ?? 0;
    if (code === 0x09 || code === 0x0a || code === 0x0d) {
      out += char;
      continue;
    }
    if (code <= 0x1f || code === 0x7f || (code >= 0x80 && code <= 0x9f)) {
      continue;
    }
    out += char;
  }
  return out;
}
