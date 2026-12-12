import { nextGroupStart } from "./group-cursor.js";

export function rotatedOrder<T>(name: string, strategy: string | undefined, members: T[]): T[] {
  const start = strategy === "rotate" ? nextGroupStart(name, members.length) : 0;
  return [...members.slice(start), ...members.slice(0, start)];
}
