export const now = () => new Date().toISOString();

export const toJson = (v: unknown) => (v === undefined ? null : JSON.stringify(v));

export const fromJson = (s: any) => (s ? JSON.parse(s) : null);

export const squash = (s: string) => s.replace(/\s+/g, " ").trim();
