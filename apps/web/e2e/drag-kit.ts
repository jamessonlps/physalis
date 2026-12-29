import { expect, type Locator, type Page } from '@playwright/test';

export type Box = { x: number; y: number; width: number; height: number };

export async function twoFrames(page: Page): Promise<void> {
  await page.evaluate(
    () =>
      new Promise<void>((resolve) => {
        requestAnimationFrame(() => {
          requestAnimationFrame(() => {
            resolve();
          });
        });
      }),
  );
}

export async function settledBox(page: Page, locator: Locator): Promise<Box> {
  let last = '';
  let streak = 0;
  let stable: Box | undefined;
  await expect
    .poll(async () => {
      const box = await locator.boundingBox();
      if (box === null) return false;
      const key = [box.x, box.y, box.width, box.height].join(',');
      streak = key === last ? streak + 1 : 0;
      last = key;
      await twoFrames(page);
      if (streak >= 3) stable = box;
      return streak >= 3;
    })
    .toBe(true);
  if (stable === undefined) throw new Error('the card or the drag target is not visible');
  return stable;
}

export interface HeldWrite {
  release: () => void;
  seen: () => boolean;
  dispose: () => Promise<void>;
}

export async function holdWrite(page: Page, urlPattern: RegExp, method: 'POST' | 'PATCH'): Promise<HeldWrite> {
  let release: () => void = () => undefined;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  let seen = false;
  await page.route(urlPattern, async (route) => {
    if (route.request().method() === method) {
      seen = true;
      await gate;
    }
    await route.continue();
  });
  return {
    release: () => {
      release();
    },
    seen: () => seen,
    dispose: async () => {
      release();
      await page.unrouteAll({ behavior: 'ignoreErrors' });
    },
  };
}

export async function watchSnapback(origin: Locator, selector: string, text: string, directOnly = false): Promise<void> {
  await origin.evaluate(
    (element, { selector: wanted, text: label, directOnly: direct }) => {
      element.setAttribute('data-snapback-count', '0');
      const observer = new MutationObserver((mutations) => {
        for (const mutation of mutations) {
          for (const node of mutation.addedNodes) {
            if (!(node instanceof HTMLElement)) continue;
            const matches = node.matches(wanted) ? [node] : Array.from(node.querySelectorAll(wanted));
            if (matches.some((match) => match.textContent.includes(label))) {
              const current = Number(element.getAttribute('data-snapback-count') ?? '0');
              element.setAttribute('data-snapback-count', String(current + 1));
            }
          }
        }
      });
      observer.observe(element, { childList: true, subtree: !direct });
    },
    { selector, text, directOnly },
  );
}
