import { test } from "node:test";
import assert from "node:assert/strict";
import { attempt, attemptOr, attemptAsync, succeeded, succeededAsync } from "../shared/attempt.js";

const boom = () => { throw new Error("boom"); };

test("attempt returns the value, or undefined when the call throws", () => {
  assert.equal(attempt(() => 7), 7);
  assert.equal(attempt(boom), undefined);
});

test("attemptOr keeps a null result and uses the fallback only when the call throws", () => {
  assert.equal(attemptOr(() => null as string | null, "old"), null);
  assert.equal(attemptOr(boom, "old"), "old");
});

test("attemptAsync returns the resolved value, or undefined when the call rejects or throws", async () => {
  assert.equal(await attemptAsync(async () => "ok"), "ok");
  assert.equal(await attemptAsync(async () => boom()), undefined);
  assert.equal(await attemptAsync(() => Promise.reject(new Error("no"))), undefined);
});

test("succeeded is true for a call that returns a falsy value and false for one that throws", async () => {
  assert.equal(succeeded(() => ""), true);
  assert.equal(succeeded(boom), false);
  assert.equal(await succeededAsync(async () => ""), true);
  assert.equal(await succeededAsync(async () => boom()), false);
});
