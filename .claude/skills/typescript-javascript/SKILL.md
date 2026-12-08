---
name: typescript-javascript
description: "TypeScript/modern JavaScript conventions for CleanConnect browser modules and Netlify Functions. Use when writing or reviewing any .ts/.js code."
---

# TypeScript / JavaScript conventions

- ES modules everywhere. TypeScript for functions (`netlify/functions/*.ts`) and shared libraries (`src/lib/*.ts`). Keep `strict: true`.
- Netlify Functions use the Web-standard signature:
  `export default async (req: Request, context: Context) => Response` plus `export const config: Config = { path: "/api/..." }`.
- Validate every request body with a schema (e.g. zod) before using it. Return `400` with a safe error code, never a stack trace.
- Money is integer **cents** (`number`, checked with `Number.isSafeInteger`). Never use floats for money.
- Dates are ISO strings in UTC; display them in `America/New_York`.
- Use `fetch`, `ReadableStream`, `crypto.subtle` / `node:crypto`. Don't add a dependency for something the platform already does.
- Errors: throw typed errors inside functions, and map them to `Response` objects in one place (`_lib/http.ts`).
- Never log secrets, tokens, the `Authorization` header or full request bodies with personal data.
- Name things for what they do (`createBooking`, `computeQuote`). Keep pure logic (pricing, path validation) in separate modules so it can be unit-tested.
- Don't use `innerHTML` with dynamic data. Use `textContent`, or a sanitizer for Markdown.
