#!/usr/bin/env node
// Connects a seller's Sheet to the shop: checks their Apps Script answers, then saves
// "seller:{slug}" in KV. Needs a one-time "npx wrangler login".
//
//   npm run register -- auntie-mei https://script.google.com/macros/s/XXXX/exec <secret>
//   npm run register -- auntie-mei <url> <secret> --local      (wrangler dev instead of production)
//
// Remove a shop:  npx wrangler kv key delete --binding SHOP_KV --remote "seller:auntie-mei"
import { spawnSync } from "node:child_process";

const [slug, execUrl, secret, flag] = process.argv.slice(2);
const fail = (msg) => { console.error("✗ " + msg); process.exit(1); };

if (!slug || !execUrl || !secret) fail("usage: npm run register -- <slug> <exec-url> <secret> [--local]");
if (!/^[a-z0-9][a-z0-9-]{1,31}$/.test(slug) || ["img", "healthz", "api", "admin", "demo"].includes(slug)) fail("slug must be 2-32 lower-case letters, digits or dashes (and not a reserved word)");
if (!/^https:\/\/script\.google\.com\/macros\/s\/[^/]+\/exec$/.test(execUrl)) fail("the URL should look like https://script.google.com/macros/s/.../exec");
if (secret.length < 16) fail("the secret looks too short; copy it from Sheet Shop > Show connection details");

// 1. Does the script answer, and does it return shop data? (Node's fetch follows Google's redirect.)
const res = await fetch(execUrl + "?action=shop");
const text = await res.text();
let data;
try { data = JSON.parse(text); } catch { fail("the script returned a web page, not data. Is it deployed with access 'Anyone'?"); }
if (!data.ok) fail("the script answered with an error: " + (data.message ?? "unknown"));
const products = data.tabs?.Products?.length ?? 0;
console.log("✓ script answers: " + products + " product rows, tabs: " + Object.keys(data.tabs ?? {}).join(", "));

// 2. Save the config in KV.
const value = JSON.stringify({ mode: "apps_script", execUrl, secret });
const where = flag === "--local" ? "--local" : "--remote";
const put = spawnSync("npx", ["wrangler", "kv", "key", "put", "--binding", "SHOP_KV", where, "seller:" + slug, value], { stdio: "inherit" });
if (put.status !== 0) fail("wrangler kv key put failed (run 'npx wrangler login' first?)");
console.log("✓ registered. Shop: https://snacks.verydabeng.com/" + slug + "  (problems in the Sheet show up there as a list)");
