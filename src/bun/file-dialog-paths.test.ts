import { expect, test } from "bun:test";
import { pickedPaths, singlePickedPath } from "./native-pick.ts";

test("Electrobun 2 dialog arrays preserve exact selections without probing comma-joined alternatives", () => {
  const paths = ["/d/Backups", "/Library", "/d/2026,/Foo, Bar "];
  expect(pickedPaths({ paths }, () => { throw new Error("Unexpected path reconstruction"); })).toEqual(paths);
  expect(singlePickedPath({ paths })).toBeNull();
  expect(singlePickedPath({ paths: ["/d/2026,/Foo, Bar "] })).toBe("/d/2026,/Foo, Bar ");
  expect(singlePickedPath({ paths: [] })).toBeNull();
  expect(singlePickedPath({ paths: ["relative"] })).toBeNull();
  expect(pickedPaths({ paths: ["relative", "/d/a"] })).toEqual(["/d/a"]);
});
