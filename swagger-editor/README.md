# Swagger editor

A browser editor for Swagger / OpenAPI 2.0 files, in JSON or YAML. Every part of a file gets a form
built from the official OpenAPI 2.0 schema, so mandatory fields, allowed values and the shape of each
object come from the specification itself. Saving writes back into the opened file and changes only
what was edited. Angular 17, no server: files never leave the browser.

It is separate from the template editor (`../json-editor`) and from the Spring Boot application.

## Run it

```bash
cd swagger-editor
npm install
npm start
```

Then open http://localhost:4200 in **Chrome or Edge**. Those can save straight into the opened file;
other browsers download a changed copy. The published version is at `/swagger/` on the repository's
GitHub Pages site (see `.github/workflows/pages.yml`).

## What it does

The layout follows the product owner's sketch.

- **Left column**: a search box, **API settings**, the **WS** box (one row per path, with badges for
  its methods) and the **Data types** box (the models). Shared parameters and responses sit in a
  folded section below.
- **A web service** (a path) shows:
  - its **URL**, editable;
  - the **parameters** shared by all its methods;
  - a tab per method: GET, POST, PUT and DELETE always, PATCH, HEAD and OPTIONS when used or added.
- **Each method tab** has its details (summary, operationId, tags, description), then **Input**
  (parameters and request body) and **Return** (status code, description, returned type). These rows
  are edited directly, with a type picker offering plain values, the document's data types and
  lists of either.
- **A data type** shows as a table of its fields: name, type, required, description. A data type
  built with `allOf` says which ones it includes.
- **"All fields"** (and the "…" on a row) opens the complete form for anything less common:
  - formats, limits, examples, headers, security, extensions;
  - the complete form covers everything in the specification;
  - picking the WS or data type in the outline brings the simple screen back.
- **Forms** for everything in the specification:
  - each field gets a control for its kind: a list of allowed values, true/false, a number, text, a
    list of texts, a reference picker, or JSON for values that can be anything;
  - mandatory fields are marked, and the specification's own description is shown under each field;
  - lists and named entries (parameters, responses, properties) are shown inside the page that holds
    them;
  - fields a part does not have yet can be added, and rarely used ones wait behind "More fields";
  - `x-...` extensions have their own section.
- **Where the specification offers alternatives**, the form follows the value. A parameter is a
  body, query, header, path or form parameter, each with its own fields; changing `in` switches
  between them. The same goes for security schemes.
- **References**:
  - renaming a model, a shared parameter or a shared response updates every `$ref` to it;
  - renaming a security scheme updates the security requirements that name it;
  - "Used by" lists where something is referred to;
  - a reference can be followed with one click.
- **A source tab** shows the JSON or YAML of whatever is selected, editable.
- **Undo and redo** for every change.

## Checks

The document is checked on every change, in two layers:

1. **Against the specification**: the official schema (`swagger-schema-official`), walked by this
   editor so that the messages name the field and agree with the forms. A complete JSON Schema
   validator (ajv) double-checks the result, so "valid" always means valid.
2. **What a schema cannot express**:
   - a `$ref` pointing at nothing;
   - `{placeholders}` in a path without a matching `in: path` parameter, and the reverse;
   - duplicate `operationId`s and duplicate parameters;
   - more than one body parameter, or body and form parameters together;
   - undefined security schemes or unknown scopes;
   - `required` naming a property that does not exist;
   - models, parameters and responses nothing uses (warnings).

## What saving does to the file

- **JSON**: written with the file's own indentation, line endings and key order.
- **YAML**:
  - the parsed document is kept and only the parts that changed are replaced, so comments, quoting,
    inline lists and the rest of the layout survive;
  - new status codes follow the file's style (`200:` rather than `"200":`);
  - comments typed into the source tab are not kept.
- A file whose layout cannot be reproduced exactly is re-formatted on its first save. The problems
  page says so beforehand.

## Not supported yet

- **OpenAPI 3.x**: such a file is recognised and refused with a message. The code is organised so it
  can be added: `spec/schema-nav.ts` reads whichever schema it is given.
- **References to other files** (`$ref: other.yaml#/...`): kept, but not opened or checked.
- **Multi-document YAML files**.

## Code

| Where | What |
|-------|------|
| `src/app/spec/spec-file.ts` | Reading JSON or YAML, and writing back only what changed. |
| `src/app/spec/schema-nav.ts` | What the specification says about any place in a document. |
| `src/app/spec/checks.ts` | The checks. |
| `src/app/spec/edits.ts` | Changes: renames that keep references, reordering, starting values. |
| `src/app/spec/labels.ts` | Names and one-line summaries for the screens. |
| `src/app/spec/types.ts` | The type picker's choices, and applying one without losing the rest. |
| `src/app/editor.store.ts` | The open file as signals: undo/redo, selection, open and save. |
| `src/app/outline/` | The left column. |
| `src/app/ws/`, `src/app/data-type/` | The web service and data type screens of the sketch. |
| `src/app/detail/` | The complete form, for everything else. |
| `src/app/spec/sample.ts` | A made-up API for "Try the sample" and the tests. |

## Tests

```bash
npm test -- --watch=false --browsers=ChromeHeadless
```

With Edge instead of Chrome, point `CHROME_BIN` at `msedge.exe` first.
