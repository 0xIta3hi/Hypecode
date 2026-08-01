# Mobile CLI Output Formatting Improvements

## Overview

Enhanced the mobile display of Copilot CLI interactive prompts and TUI elements to provide a cleaner, more readable experience on mobile devices.

## Problem

The Copilot CLI uses rich terminal UI (TUI) elements including:
- **Box drawing characters** (│, ┌, ┐, ─, etc.) for visual containers
- **Arrow key navigation** (》, ✓) for selection indicators
- **Multi-column layouts** for model lists
- **ANSI escape sequences** for colors and cursor positioning
- **Interactive prompts** (Yes/No dialogs, model selectors)

These elements displayed poorly on mobile, resulting in:
- Messy, unreadable output with broken box drawings
- Duplicate model entries from TUI redraws
- Confusing navigation indicators
- TUI artifacts and cursor movement noise

## Solution

Implemented a **TUI-to-Mobile adapter** that intelligently processes terminal output:

### 1. Enhanced ANSI Cleaning (`extension/src/cli-session-manager.ts`)

Updated `cleanAnsiForMobile()` to:
- Convert box drawing characters to ASCII equivalents
  - `│` → `|` (vertical lines)
  - `─` → `—` (horizontal lines)
  - `┌┐┘` → `+` (corners)
  - `》` → `> ` (selection arrow)
  - `✓` → `[✓]` (checkmark)
- Remove TUI artifacts (cursor repositioning, clearing)
- Clean up lines that are only box drawing remnants

### 2. Mobile-Side Processing (`mobile/app/chat.js`)

#### Enhanced `stripAnsi()`
- Same box drawing conversion as extension
- Removes backspaces and overwriting artifacts
- Converts arrows and special symbols

#### Updated Filter Patterns
Added filtering for:
- Box drawing only lines (after conversion): `/^[+=|—]+$/`
- Selection arrow noise: `/^[》>\s]*$/`
- TUI navigation hints: `/^Use.*to navigate/`
- Duplicate model entries

#### Interactive Prompt Detection

New `detectPromptType()` function identifies:
- **Confirmation dialogs**: Yes/No prompts
- **Model selectors**: Model list menus
- **Arrow lists**: Navigable option lists
- **Menu selects**: Numbered option menus

#### Smart Formatting

New `formatInteractiveOutput()` function:
- **Confirmation prompts**: Formats as `[1] Yes`, `[2] No`
- **Model lists**: Removes duplicates, cleans up noise
- **Menu options**: Converts `1. Option` → `[1] Option`
- **Arrow lists**: Preserves selection state clearly

#### Message Classification

Added new message type: `interactive`
- Detected by `MESSAGE_PATTERNS.interactive`
- Rendered with special styling (amber highlight)
- Shows "⚡ Action Required" header

### 3. Visual Styling

New `interactiveMessage` style:
- Amber background with border
- Lightning bolt icon (⚡)
- Monospace font for options
- Centered, card-like appearance

## Examples

### Before: Model Selection
```
┌─────────────────────────────────────┐
│ models [model]                      │
│ Select AI model to use              │
├─────────────────────────────────────┤
│ 》Claude Sonnet 4.5 (default) ✓    │
│ 1x                                  │
│   Claude Haiku 4.5                  │
│ 0.33x                               │
│   GPT-5.2-Codex                     │
│ 1x                                  │
└─────────────────────────────────────┘
```

### After: Model Selection
```
models [model]
Select AI model to use
> Claude Sonnet 4.5 1x
  Claude Haiku 4.5 0.33x
  GPT-5.2-Codex 1x
```

### Before: Folder Trust Prompt
```
┌────────────────────────────────────┐
│ Confirm folder trust               │
├────────────────────────────────────┤
│ Copilot may read files...          │
│ Do you trust the files?            │
│ 1. Yes                             │
│ 2. Yes, and remember               │
│ 3. No (Esc)                        │
└────────────────────────────────────┘
```

### After: Folder Trust Prompt
```
⚡ Action Required
Do you trust the files in this folder?
[1] Yes
[2] Yes, and remember this folder for future sessions
[3] No (Esc)
```

## Files Modified

1. **`extension/src/cli-session-manager.ts`**
   - Enhanced `cleanAnsiForMobile()` function
   - Box drawing character conversion
   - TUI artifact removal

2. **`mobile/app/chat.js`**
   - Enhanced `stripAnsi()` function
   - Updated `FILTER_PATTERNS`
   - Added `PROMPT_PATTERNS` for detection
   - Added `detectPromptType()` function
   - Added `formatInteractiveOutput()` function
   - Updated `cleanCliOutput()` to use prompt detection
   - Added `interactive` message type
   - Updated `classifyLine()` function
   - Updated `renderMessage()` to handle interactive prompts
   - Added `interactiveMessage` styles

## Testing

### Manual Testing Steps

1. **Launch Copilot CLI** from mobile app
2. **Test `/model` command**:
   - Verify model list displays cleanly
   - Check for duplicate removal
   - Verify selection indicator is clear (`> Model name`)
3. **Trigger folder trust prompt**:
   - Navigate to untrusted folder
   - Verify Yes/No options are clearly formatted
   - Check for interactive message styling
4. **Test arrow key navigation**:
   - Use ↑↓ buttons to navigate model list
   - Verify selection updates are clear
   - Check for TUI artifact filtering
5. **Test other prompts**:
   - File selectors
   - Mode switches
   - Confirmation dialogs

### Automated Testing

Run test script:
```bash
node test-ansi-cleaning.js
```

## Future Enhancements

### Option A: Native Mobile Pickers
Detect model selection menus and show native React Native picker:
```javascript
// Instead of text list, show:
<Picker>
  <Picker.Item label="Claude Sonnet 4.5 (1x)" value="claude-sonnet-4.5" />
  <Picker.Item label="Claude Haiku 4.5 (0.33x)" value="claude-haiku-4.5" />
</Picker>
```

### Option B: Tap-to-Select Menus
Detect menu state and allow direct tap-to-select on mobile instead of arrow key navigation.

### Option C: Real-time TUI State
Track TUI state and show only final state of interactive elements, filtering all intermediate navigation steps.

## Design Decisions

1. **Box Drawing → ASCII**: Preserves structure better than complete removal
2. **Conservative Filtering**: Prefer showing slightly noisy output over losing information
3. **Interactive Styling**: Amber color indicates "action required" without being alarming
4. **Backward Compatibility**: Existing ANSI stripping maintained for non-interactive output

## Performance Impact

- Minimal: Additional regex replacements are fast
- Prompt detection runs once per message batch
- No impact on streaming performance
- Filter patterns use efficient regex matching

## Known Limitations

1. **Complex TUI Tables**: Multi-column tables may still display awkwardly
2. **Dynamic Progress Bars**: Continuously updating elements may show multiple states
3. **Unicode Edge Cases**: Some rare box drawing variants may not be converted
4. **Context Loss**: Converting box drawings loses some visual structure

## Troubleshooting

### Issue: Box drawings still showing
**Solution**: Check that `stripAnsi()` is being called before display

### Issue: Models still duplicated
**Solution**: Verify filter patterns are matching; may need to add specific patterns for new model list formats

### Issue: Interactive prompts not detected
**Solution**: Add new patterns to `PROMPT_PATTERNS` object

### Issue: Selection state unclear
**Solution**: Adjust formatting in `formatInteractiveOutput()` for arrow lists

## References

- ANSI escape codes: https://en.wikipedia.org/wiki/ANSI_escape_code
- Box drawing characters: https://en.wikipedia.org/wiki/Box-drawing_character
- Node-PTY documentation: https://github.com/microsoft/node-pty
