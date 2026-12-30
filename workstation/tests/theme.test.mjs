import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

import {
  UI_THEMES,
  isThemeName,
  nextTheme,
  normalizeTheme,
  themeOverridesEnvironment,
  themeUsesDarkPanels,
} from '../packages/surface-webxr/src/theme.js';

test('theme names normalize and cycle through all three choices', () => {
  assert.deepEqual([...UI_THEMES], ['light', 'dark', 'periwinkle']);
  assert.equal(isThemeName('periwinkle'), true);
  assert.equal(isThemeName('unknown'), false);
  assert.equal(normalizeTheme('unknown'), 'light');
  assert.equal(nextTheme('light'), 'dark');
  assert.equal(nextTheme('dark'), 'periwinkle');
  assert.equal(nextTheme('periwinkle'), 'light');
});

test('only the dark theme selects dark binary panel fallbacks', () => {
  assert.equal(themeUsesDarkPanels('light'), false);
  assert.equal(themeUsesDarkPanels('periwinkle'), false);
  assert.equal(themeUsesDarkPanels('dark'), true);
});

test('periwinkle owns the visible environment without changing other themes', () => {
  assert.equal(themeOverridesEnvironment('light'), false);
  assert.equal(themeOverridesEnvironment('dark'), false);
  assert.equal(themeOverridesEnvironment('periwinkle'), true);
});

