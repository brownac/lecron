# Contributing

## Setup

```sh
npm install
npm run build
```

Node 22 or newer is required.

## Tests

Run the unit tests:

```sh
npm test
```

Changes must pass the end-to-end tests in a real browser before they are
accepted. The end-to-end tests use Playwright with Chromium. Install the
browser once after `npm install`:

```sh
npx playwright install chromium
```

Then build and run the browser tests:

```sh
npm run build
npm run test:e2e
```

Add or update an end-to-end test when you change page behavior, HTMX
interactions, styles, or layout elements.

## Checks before you submit

1. `npm run build` passes.
2. `npm test` passes.
3. `npm run test:e2e` passes in Chromium.
