import { describe, it, expect } from 'vitest';
import { decideScanKind, captionSignal, MENU_MIN_ITEMS } from '../src/menu-kind.js';

// A scan shaped like identifyImage()'s normalised output. Defaults are the
// "nothing found" case, so each test states only what it is actually testing.
function scan(over = {}) {
  return {
    kind: 'unclear',
    ingredientsLegible: false,
    ingredients: [],
    productName: null,
    variant: null,
    brand: null,
    barcode: null,
    containsStatementText: null,
    dishName: null,
    typicalConcerns: [],
    notes: null,
    empty: true,
    ...over,
  };
}

const dishes = (n) => Array.from({ length: n }, (_, i) => ({ as_printed: `dish ${i}` }));
const ing = (n) => Array.from({ length: n }, (_, i) => ({ name: `ingredient ${i}` }));

describe('decideScanKind — label wins on hard evidence', () => {
  it('routes a valid barcode to the label path', () => {
    expect(decideScanKind(scan({ barcode: '028400705769' })).route).toBe('label');
  });

  it('lets a barcode outrank a caption saying "menu"', () => {
    // A barcode is a fact and has already passed the UPC checksum upstream; a
    // caption is a claim. Menus do not carry barcodes.
    const out = decideScanKind(scan({ barcode: '028400705769' }), { caption: 'menu' });
    expect(out.route).toBe('label');
    expect(out.reason).toBe('barcode');
  });

  it('routes a readable ingredient list to the label path', () => {
    expect(decideScanKind(scan({ ingredientsLegible: true, ingredients: ing(12) })).route)
      .toBe('label');
  });

  it('routes a single named product to the label path', () => {
    expect(decideScanKind(scan({ productName: 'Oreo Original' })).route).toBe('label');
  });

  it('routes a photo with no menu signal at all to the label path', () => {
    // Every unreadable-label photo the app answers today lands here. It must
    // keep reaching the existing path rather than being asked about.
    const out = decideScanKind(scan());
    expect(out.route).toBe('label');
    expect(out.reason).toBe('no menu signal');
  });
});

describe('decideScanKind — the label photos that could read as menus', () => {
  // These are the awkward cases named in the spec's §11.3a regression batch.
  // Every one must still come out as a label: this protects a live feature.
  it('a multipack naming two products is still a label', () => {
    expect(decideScanKind(scan({
      productName: 'Assorted Biscuits',
      menuItems: dishes(2),
    })).route).toBe('label');
  });

  it('a label photographed beside a second package is still a label', () => {
    expect(decideScanKind(scan({
      ingredientsLegible: true,
      ingredients: ing(9),
      menuItems: dishes(2),
    })).route).toBe('label');
  });

  it('a dense ingredient panel misread as several items is STILL a label without menu structure', () => {
    // The expensive direction to get wrong. Item count alone must not be able
    // to take an ingredient list away from the existing path.
    const out = decideScanKind(scan({
      ingredientsLegible: true,
      ingredients: ing(20),
      menuItems: dishes(6),
      menuPrices: false,
      menuSections: false,
    }));
    expect(out.route).toBe('label');
    expect(out.reason).toBe('readable ingredient list');
  });
});

describe('decideScanKind — menus', () => {
  it('routes several orderable items to the menu path', () => {
    expect(decideScanKind(scan({ menuItems: dishes(14) })).route).toBe('menu');
  });

  it('needs no prices at all — set menus and chalkboards print none', () => {
    const out = decideScanKind(scan({
      menuItems: dishes(8),
      menuPrices: false,
      menuSections: false,
    }));
    expect(out.route).toBe('menu');
  });

  it('reads a menu that prints ingredients under each dish as a MENU', () => {
    // "Green curry — coconut milk, bamboo shoots, basil, fish sauce" is a
    // comma-separated ingredient list on a menu. Counting resolves it: several
    // names each with their own list is a menu, not a label.
    const out = decideScanKind(scan({
      ingredientsLegible: true,
      ingredients: ing(16),
      menuItems: dishes(6),
      menuPrices: true,
    }));
    expect(out.route).toBe('menu');
  });

  it('accepts section headings instead of prices as the structural signal', () => {
    const out = decideScanKind(scan({
      ingredientsLegible: true,
      ingredients: ing(16),
      menuItems: dishes(6),
      menuPrices: false,
      menuSections: true,
    }));
    expect(out.route).toBe('menu');
  });
});

describe('decideScanKind — the threshold', () => {
  it(`treats ${MENU_MIN_ITEMS} items as several and fewer as not`, () => {
    expect(decideScanKind(scan({ menuItems: dishes(MENU_MIN_ITEMS) })).route).toBe('menu');
    expect(decideScanKind(scan({ menuItems: dishes(MENU_MIN_ITEMS - 1) })).route).not.toBe('menu');
  });

  it('asks rather than guessing on one or two items with nothing else', () => {
    const out = decideScanKind(scan({ menuItems: dishes(2) }));
    expect(out.route).toBe('ask');
  });
});

describe('decideScanKind — the caption', () => {
  it('settles an otherwise ambiguous photo', () => {
    const out = decideScanKind(scan({ menuItems: dishes(1) }), { caption: 'menu' });
    expect(out.route).toBe('menu');
    expect(out.reason).toBe('caption');
  });

  it('cannot take an ingredient list away from the label path', () => {
    const out = decideScanKind(
      scan({ ingredientsLegible: true, ingredients: ing(10) }),
      { caption: 'this is a menu' }
    );
    expect(out.route).toBe('label');
  });
});

describe('captionSignal', () => {
  it('reads a plain "menu"', () => {
    expect(captionSignal('menu')).toBe('menu');
  });

  it('reads packaging words as label', () => {
    expect(captionSignal('back of pack')).toBe('label');
    expect(captionSignal('can I eat this packet')).toBe('label');
  });

  it('returns null when both or neither appear', () => {
    // "Is this menu item on the label?" must resolve to neither.
    expect(captionSignal('is this menu item on the label')).toBeNull();
    expect(captionSignal('can I eat this')).toBeNull();
  });

  it('is null-safe on missing and non-string captions', () => {
    expect(captionSignal(undefined)).toBeNull();
    expect(captionSignal('')).toBeNull();
    expect(captionSignal('   ')).toBeNull();
    expect(captionSignal(42)).toBeNull();
  });
});

describe('decideScanKind — never throws on bad model output', () => {
  it('survives a null scan', () => {
    expect(decideScanKind(null).route).toBe('label');
  });

  it('survives wrong-typed array fields', () => {
    const out = decideScanKind({ ingredientsLegible: true, ingredients: 'nope', menuItems: 7 });
    expect(out.route).toBe('label');
  });
});
