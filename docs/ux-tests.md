# UX tests

Design of 2026-12-29, not built yet. The tasks and their order are in the owner's
notes. Why: three minutes on an iPhone found three bugs in the training screen
that no test could see, because every browser spec runs as "Desktop Chrome".

## What runs when

| When                      | What                                                                | Who looks         |
| ------------------------- | ------------------------------------------------------------------- | ----------------- |
| Every pull request (CI)   | The existing desktop specs, plus the phone specs in two sizes       | CI, blocks        |
| Every CI run              | Screenshots of every screen, light and dark, as a workflow artifact | nobody, on demand |
| Before `next` goes `main` | An agent looks through those screenshots of the changed screens     | agent, reports    |
| Before a large release    | Ten minutes on a real iPhone                                        | owner             |

The rules below catch what is broken. The agent and the owner catch what is
merely bad: cramped, confusing, ugly.

## Phone projects

Two Playwright projects beside the desktop one. They run `e2e/phone/*.spec.ts`;
the desktop project ignores that folder.

- `phone-small`: Chromium, 320 px wide. If it fits here, it fits on a 360 px Android.
- `phone`: iPhone 13 (390 px), WebKit in CI and Chromium elsewhere
  (`process.env.CI`). The agents' containers have no WebKit, and `npm run verify`
  must keep running there. CI installs `chromium webkit`.

Both use touch, `e2e/fakeSupabase.ts`, and rows as long as real ones: long session
titles, long answers, six AI models. Short test data hides overflow.

## The checks

1. **Nothing sticks out.** No visible button, link, field, menu or dialog reaches
   past the left or right edge, and the page itself does not scroll sideways.
   The page width alone is not enough: of the four overflows found so far, it
   shows one, because fixed bars, menus and `overflow-x-hidden` do not widen the
   page. Elements inside a container that is meant to scroll sideways are exempt.
2. **The same with everything open.** On each screen, open every
   `aria-haspopup` trigger, submenus included, and repeat check 1.
3. **Nothing is covered.** While a toast is showing, the buttons of the fixed bar
   still take a tap: `click({ trial: true })` fails when something lies on top.
4. **No dead ends.** In training, "Weiter" is available after a right answer and
   after "Lösung anzeigen"; with "Sofortiges Feedback" on, after any answer.
   Without that setting, one wrong answer keeps it locked, as intended.

The core of check 1, as tried out:

```ts
const outside = (page: Page) =>
  page.evaluate(() => {
    const width = document.documentElement.clientWidth;
    return [
      ...document.querySelectorAll(
        'button, a[href], input, select, textarea, [role^=menuitem], [role=dialog], [role=menu]',
      ),
    ]
      .filter((el) => el.checkVisibility({ opacityProperty: true, visibilityProperty: true }))
      .filter((el) => {
        const { left, right, width: own } = el.getBoundingClientRect();
        return own > 1 && (left < -1 || right > width + 1);
      })
      .map((el) => el.getAttribute('aria-label') ?? el.textContent);
  });
```

Two traps: "Weiter" needs `exact: true`, because "Weitere Aktionen zur Frage"
matches it too. And each screen waits for its own content before it is checked,
or an empty page passes.

## Screens

Landing page, login, dashboard, session list, "Neue Session", training (menus,
comments, before and after the answer), session and exam analytics, search,
upload, settings, premium page, cancellation. Checks 1 and 2 loop over this list;
a new route is added to it in the same pull request.

## Known bugs do not block

A spec for a bug that is still open is marked `test.fail()` with the bug in a
comment. CI stays green, and turns red once the bug is fixed until the mark is
removed. That proves the spec sees the bug, and the fix cannot be undone later.
Never skip a spec instead.

## Tried out on 2026-12-29

A throwaway version against `next` (8365994), Chromium only, twelve screens:

| Finding                                                               | Check | Width    |
| --------------------------------------------------------------------- | ----- | -------- |
| "Weiter" stays locked after a wrong answer with "Sofortiges Feedback" | 4     | 390      |
| Toast covers "Zurück" and "Weiter"                                    | 3     | 390      |
| AI model submenu opens past the left edge (-86 px)                    | 2     | 390      |
| Session list is 280 px too wide with a long title                     | 1     | 390, 320 |
| New: "Weiter" is cut off while "Lösung anzeigen" is showing           | 1     | 360, 320 |
| New: "Zum Dashboard" in the header of the landing page is cut off     | 1     | 320      |

The 28 tests took about a minute, build included. Not tried: WebKit, dark mode,
opening every menu automatically (only the one above), and screens with much data;
dashboard, search and analytics were nearly empty.

## What this does not cover

WebKit in CI is not Safari on an iPhone: no on-screen keyboard, no address bar
that moves, no safe area at the bottom. Pixel comparison is left out on purpose,
it breaks with every wanted change. axe-core is a separate task.
