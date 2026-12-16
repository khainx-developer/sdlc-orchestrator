export const fwd = (p: string) => p.replaceAll("\\", "/");

export function optionOf(argv: string[], name: string): string | undefined {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 ? argv[i + 1] : undefined;
}
