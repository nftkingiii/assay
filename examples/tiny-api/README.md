# tiny-api (demo sample)

A small date and money helper module with 10 unit tests. It exists so the Assay
demo has a repo where a change can visibly break a test.

Run the tests:

```bash
cd examples/tiny-api
npm test
```

No dependencies: Node 22 runs the TypeScript tests with its built-in type
stripping.

This sample is **seeded** for the demo, not organic usage. The demo script in
`docs/demo-script.md` asks for a change to `addMonths` that looks like a
simplification and breaks the month-end test on purpose.
