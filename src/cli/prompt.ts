/** Questions for the setup wizard. The interface lets tests answer from a script; the terminal version uses Node's readline (no dependency). */
import { createInterface } from "node:readline/promises";

export interface Choice { value: string; label: string; help?: string }

export interface Prompter {
  /** free text; Enter keeps `def` */
  ask(question: string, def?: string): Promise<string>;
  confirm(question: string, def: boolean): Promise<boolean>;
  /** numbered list; the answer is a number or a value; Enter keeps `def` */
  choose(question: string, options: Choice[], def?: string): Promise<string>;
  close(): void;
}

export function terminalPrompter(): Prompter {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  const hint = (def?: string) => (def ? ` [${def}]` : "");
  return {
    async ask(q, def) {
      const a = (await rl.question(`${q}${hint(def)}: `)).trim();
      return a || def || "";
    },
    async confirm(q, def) {
      for (;;) {
        const a = (await rl.question(`${q} [${def ? "Y/n" : "y/N"}]: `)).trim().toLowerCase();
        if (!a) return def;
        if (/^y(es)?$/.test(a)) return true;
        if (/^n(o)?$/.test(a)) return false;
        console.log("  please answer y or n");
      }
    },
    async choose(q, options, def) {
      console.log(q);
      options.forEach((o, i) => console.log(`  ${i + 1}. ${o.label}${o.value === def ? "  (current)" : ""}${o.help ? `\n       ${o.help}` : ""}`));
      for (;;) {
        const a = (await rl.question(`Choose 1-${options.length}${def ? ` [${options.findIndex((o) => o.value === def) + 1}]` : ""}: `)).trim();
        if (!a && def) return def;
        const byNum = options[Number(a) - 1];
        if (byNum) return byNum.value;
        const byVal = options.find((o) => o.value === a);
        if (byVal) return byVal.value;
        console.log("  not one of the numbers above");
      }
    },
    close() { rl.close(); },
  };
}
