// Lint step for apps-script/Code.gs: make sure it parses as JavaScript and defines the entry points.
import { readFileSync } from "node:fs";
import vm from "node:vm";

const src = readFileSync(new URL("../apps-script/Code.gs", import.meta.url), "utf8");
new vm.Script(src, { filename: "Code.gs" }); // throws on syntax errors
const ctx = vm.createContext({});
vm.runInContext(src, ctx);
for (const fn of ["doGet", "doPost", "onOpen", "placeOrder_", "readShop_", "readImage_"]) {
  if (typeof ctx[fn] !== "function") throw new Error("Code.gs is missing " + fn);
}
console.log("Code.gs OK");
