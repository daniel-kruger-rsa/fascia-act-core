import test from "node:test";
import { series } from "./series.js";
test("20 random payments match a plain ledger, series 2", () => series(20261232));
