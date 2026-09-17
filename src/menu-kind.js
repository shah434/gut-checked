// ============================================
// menu-kind.js — is this photo a restaurant MENU or a food LABEL?
//
// Spec: docs/SPEC_MENU_SCAN_2026-09-07.md §3.1.
//
// WHY THIS IS A FUNCTION AND NOT A `kind` CHECK
//
// identify.js's own header records what happened the last time one field
// decided a branch: the barcode block was nested INSIDE the PRODUCT: branch, so
// when name extraction failed, a perfectly legible barcode sitting in the frame
// was never read. The rule that came out of it — "no field can make another
// unreachable" — is why `kind: 'menu'` is ONE INPUT here rather than a switch.
//
// THE TEST IS HOW MANY ORDERABLE ITEMS ARE ON THE PAGE, NOT PRICES.
//
// A label describes ONE thing: a product, then the parts that make it up.
// Nobody orders "soy lecithin". A menu lists MANY things: each line is a whole
// dish, independent of the lines around it.
//
// Prices are deliberately NOT the test. Set menus, tasting menus and
// chalkboards routinely print none. They are supporting evidence only (§3.1
// step 4), and they earn their keep in exactly one place — see
// `ingredientsLegible` below.
//
// THE CASE THAT BREAKS A SIMPLER RULE
//
// Some menus print ingredients under each dish:
//     Green curry — coconut milk, bamboo shoots, basil, fish sauce
// That is a comma-separated ingredient list, so "does it have an ingredient
// list?" calls it a label and sends it to a product lookup. It is a menu, and a
// good one for us: those descriptions are our best evidence (§6.2). Counting is
// what resolves it — ONE name with ONE list is a label, SEVERAL names each with
// their own list is a menu.
//
// THE TWO MISTAKES ARE NOT EQUAL — SO THIS FUNCTION IS NOT SYMMETRIC
//
//   label read as menu -> we throw away a real ingredient list (the strongest
//                         evidence there is) and swap in table guesses. It also
//                         breaks a feature that already works.
//   menu read as label -> "I can't read the ingredients, try the back of the
//                         pack." Useless in a restaurant, but nobody gets a
//                         wrong answer.
//
// So every threshold here leans toward 'label', and the general form of the
// rule is: PREFER THE STRONGEST EVIDENCE ACTUALLY IN THE FRAME.
// ============================================

// Three orderable items, not two. A multipack names two products on one panel
// ("Chocolate & Vanilla"), and a label photographed beside a second package
// puts two names in frame — both are labels. Three independent dish names is
// the first count that a package does not produce by accident.
export const MENU_MIN_ITEMS = 3;

// Caption words that settle it outright. Kept deliberately short: these are
// words someone types ON PURPOSE to tell us what they sent, not words that
// happen to appear in a question. "Is this menu item ok?" is a question about
// a dish, so `menu` alone is not enough — see captionSignal().
const CAPTION_MENU = /\b(menu|restaurant menu|at a restaurant|eating out)\b/i;
const CAPTION_LABEL = /\b(label|packet|package|packaging|back of pack|ingredients?\s+list)\b/i;

// A caption is a FREE answer — the user telling us what they sent, at no token
// cost (classify.js already reads text alongside has_image). But it only ever
// breaks a tie: hard evidence in the frame outranks what someone typed, because
// people type loosely and a checksum-valid barcode does not.
//
// Returns 'menu' | 'label' | null.
export function captionSignal(caption) {
  if (typeof caption !== 'string' || !caption.trim()) return null;
  const label = CAPTION_LABEL.test(caption);
  const menu = CAPTION_MENU.test(caption);
  // Both, or neither, tells us nothing. "Is this menu item on the label?" must
  // not resolve to either.
  if (label === menu) return null;
  return label ? 'label' : 'menu';
}

// Decide what to do with a scanned photo.
//
// `scan` is identifyImage()'s normalised output, optionally carrying the menu
// fields (§3.2). Every field is read defensively: this runs on a model's
// output, so a missing or wrong-typed field must degrade the decision, never
// throw.
//
//   scan.barcode            string | null  — already checksum-validated upstream
//   scan.ingredientsLegible boolean
//   scan.ingredients        array
//   scan.productName        string | null
//   scan.menuItems          array          — orderable items the reader saw
//   scan.menuPrices         boolean        — money amounts repeated down the page
//   scan.menuSections       boolean        — headings like "Starters" / "Mains"
//
// Returns { route, reason }, where route is:
//   'label' — hand to the existing scan path, unchanged
//   'menu'  — the menu path
//   'ask'   — genuinely cannot tell; ask "Menu or food package?" (§3.1 step 5)
export function decideScanKind(scan, { caption = '' } = {}) {
  const s = scan || {};
  const items = Array.isArray(s.menuItems) ? s.menuItems.length : 0;
  const ingredients = Array.isArray(s.ingredients) ? s.ingredients.length : 0;
  const hasIngredientList = !!s.ingredientsLegible && ingredients > 0;
  const severalItems = items >= MENU_MIN_ITEMS;
  const supporting = !!s.menuPrices || !!s.menuSections;
  const fromCaption = captionSignal(caption);

  // 1. A valid barcode is the hardest evidence in this whole function. Menus do
  //    not carry one, and identify.js has already rejected anything that failed
  //    the UPC checksum, so a QR code on a menu cannot reach here. This outranks
  //    the caption on purpose: a barcode is a fact, a caption is a claim.
  if (s.barcode) return { route: 'label', reason: 'barcode' };

  // 2. A readable ingredient list is the second-hardest. A menu only takes it
  //    away by clearing a HIGHER bar than usual — several items AND a menu-only
  //    structural signal — because this is the expensive direction to get wrong
  //    (see the asymmetry note above). This is the one place prices and section
  //    headings decide anything.
  if (hasIngredientList) {
    if (severalItems && supporting) {
      return { route: 'menu', reason: 'several items with menu structure, over an ingredient list' };
    }
    return { route: 'label', reason: 'readable ingredient list' };
  }

  // 3. No ingredient list to protect, so counting alone is enough.
  if (severalItems) return { route: 'menu', reason: 'several orderable items' };

  // 4. One named product and nothing menu-shaped. This is the ordinary
  //    front-of-pack photo — the existing path already handles it well
  //    (product lookup by name), so it must keep reaching that path.
  if (s.productName) return { route: 'label', reason: 'single named product' };

  // 5. Nothing decisive in the frame. Now the caption is worth something,
  //    because it is the only signal left.
  if (fromCaption) return { route: fromCaption, reason: 'caption' };

  // 6. One or two items, no product name, no caption. Genuinely ambiguous, and
  //    guessing here is how a label gets read as a menu. Ask — one tap beats a
  //    confident wrong answer in either direction (§3.1 step 5).
  if (items > 0) return { route: 'ask', reason: 'too few items to be sure' };

  // 7. Nothing menu-like at all. Fall through to the existing scan path rather
  //    than inventing a question: this is every unreadable-label photo the app
  //    already answers today, and it must keep answering them the same way.
  return { route: 'label', reason: 'no menu signal' };
}
