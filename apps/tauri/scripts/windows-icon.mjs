import fs from "node:fs";

// Tauri 2's Windows codegen uses ICO entry zero for the live window.
// Keep every frame and its payload, but place the largest frame first.
export function prioritizeWindowIcon(file) {
  const icon = fs.readFileSync(file);
  const count = icon.readUInt16LE(4);
  if (
    icon.readUInt16LE(0) !== 0 ||
    icon.readUInt16LE(2) !== 1 ||
    !count ||
    icon.length < 6 + count * 16
  )
    throw new Error("Invalid ICO directory");
  const entries = Array.from({ length: count }, (_, i) =>
    Buffer.from(icon.subarray(6 + i * 16, 22 + i * 16)),
  );
  const area = (entry) => (entry[0] || 256) * (entry[1] || 256);
  for (const entry of entries) {
    const offset = entry.readUInt32LE(12),
      length = entry.readUInt32LE(8);
    if (offset < 6 + count * 16 || !length || offset + length > icon.length)
      throw new Error("Invalid ICO payload");
  }
  entries.sort((a, b) => area(b) - area(a));
  entries.forEach((entry, i) => entry.copy(icon, 6 + i * 16));
  fs.writeFileSync(file, icon);
}
