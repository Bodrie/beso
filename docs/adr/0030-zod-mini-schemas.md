# 0030 – The shared schemas are written for `zod/mini`, so the browser carries only the zod it uses

Date: 2026-12-09 · Status: Accepted · Plan: `IMPLEMENTATION_PLAN.md` E1 (the first of its items) · Amends: ADR 0004 (react-hook-form + zod on the web)

## Context
The first paint stood at 261.6 kB gz against a budget of 262. Since R15 every slice counted
bytes, and the budget moved three times for nothing but new keys in the shared schemas. The
plan named the way back long ago: the `zod/mini` build, guessed at "about 25 kB".

zod 4 ships two builds over one core. In the classic one every schema carries every method
(`.optional()`, `.min()`, `.email()`, …), so a bundle that builds a single `z.string()` holds
all the wrappers, all the string formats and the English wording, whatever it uses: 25.4 kB gz
on our first paint. In `zod/mini` each of those is a function, and the bundler leaves out the
ones nobody calls.

The plan proposed two builds of `packages/shared` from one source (a second tsdown entry).
That does not work as a mere switch: a mini schema has no methods to chain, so a source that
both builds accept is written with functions anyway.

## Decision

**One source and one build, written for `zod/mini`.** `packages/shared` and `apps/web` import
`* as z from 'zod/mini'` and nothing from `zod`. A second, classic build would only have
bought the API the right to chain methods on shared schemas, which it did in five places.

**The form.** What was a chain is a call, and the checks of a schema are listed in one
`check`:

| Classic | Mini |
|---|---|
| `z.string().trim().min(1, m).max(80, m)` | `z.string().check(z.trim(), z.minLength(1, m), z.maxLength(80, m))` |
| `z.int().nonnegative()`, `z.number().int().min(1).max(50)` | `z.int().check(z.nonnegative())`, `z.number().check(z.int(), z.minimum(1), z.maximum(50))` |
| `x.optional()`, `x.nullable()`, `x.array()` | `z.optional(x)`, `z.nullable(x)`, `z.array(x)` |
| `x.default(v)`, `x.catch(v)` | `z._default(x, v)`, `z.catch(x, v)` |
| `x.transform(fn)`, `x.pipe(y)` | `z.pipe(x, z.transform(fn))`, `z.pipe(x, y)` |
| `obj.extend({ … })`, `obj.pick({ … })` | `z.extend(obj, { … })`, `z.pick(obj, { … })` |
| `x.refine(fn, { message, path })` | `x.check(z.refine(fn, { message, path }))` |

A mini schema keeps `parse`, `safeParse`, `check` and, on an object, `shape`. Types are
`z.ZodMiniType`; `z.infer`, `z.input` and `z.output` are the same.

**The API keeps the classic build for schemas of its own** (the environment, route
parameters, a module's own DTOs). Both builds make the same core definitions, which is all
that nestjs-zod, the validation pipe, the response serializer and the OpenAPI document read,
so nothing there changed. Where an API schema is built on a shared one it uses the functions
both builds have, `z.optional(uuidSchema)` and `z.object({ ...cursorQuerySchema.shape, q })`,
never a method on the shared schema.

**Wording.** The mini build brings no sentences: an issue without a message of its own reads
"Invalid input".
- The browser ships none. R15 already asks that whatever a form can show has its message in
  the schema, and the seven schemas behind the web's forms were checked for it: every check
  has one, but for two length limits on fields nobody types (the bot check's token, the
  invite code), which the safety net in `messages.ts` words anyway.
- The API installs zod's English when it starts (`installZodWording`, called by
  `configureApp`), because logs and API clients read those sentences. Classic zod installs the
  same wording by itself with the first classic schema that is built; the API says it so that
  its answers do not hang on which file loads first.

**Kept out.** oxlint refuses `from 'zod'` in `packages/shared` and `apps/web`
(`no-restricted-imports`): one classic schema anywhere on the first paint brings the whole
classic library back. The budget in `scripts/bundle-budget.mjs` comes down from 262 to 248 kB,
so the gain is not spent unnoticed, and a jump of about 15 kB there means a dependency
brought the classic build in.

**How the rewrite was checked.** The 362 chained calls were rewritten by a script that asks
the type checker whether the receiver is a zod schema (so `Math.max` and `text.trim()` stay)
and of which kind (a text's `min` is `minLength`, a number's is `minimum`). Before and after,
the definition tree of all 178 exported schemas was written out: kinds, checks, limits,
patterns, messages, defaults and the source of every function in them. The two dumps are
identical to the byte.

## Consequences
- First paint 247.0 kB gz, 14.6 less; zod's share fell from 25.4 to 10.7 kB. The plan's
  25 kB was the size of the classic chunk, not the difference.
- Schemas read from the outside in: the wrapper comes first, `z.optional(z.string().check(…))`.
  `z._default` carries its underscore because `default` is a reserved word; the linter allows
  that one name. It also mistakes `z.catch(schema, value)` for a promise's `catch`; the two
  places that use it say so.
- The mini build does not compile object schemas into functions. A page of twenty posts
  parses in about 0.18 ms instead of 0.04 ms on the development box, which nobody will feel.
  The classic build also tried `Function('')` once on every page to learn whether it may
  compile, which a content security policy without `unsafe-eval` refuses and reports; the
  mini build does not try, so that report is gone before the policy is enforced (`BACKLOG.md`).
- The API holds both builds in memory. That costs nothing a server notices and keeps its own
  schemas in the familiar form.
- A new message-less check in a schema a form uses shows "Invalid input" in the browser where
  it showed zod's English before. Neither is a sentence for a member; the rule stays that the
  schema spells it out.
- The rest of E1 is untouched and stays in the plan: a preload for the Latin Inter subset,
  `fetchpriority` on the first feed picture, `srcset` for post pictures, prefetching a route's
  chunk on hover, and the Lighthouse run that measures them.
