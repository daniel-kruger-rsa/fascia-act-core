import test from "node:test";
import { series } from "./series.js";
test("20 random payments match a plain ledger, series 1", () => series(20261240));
