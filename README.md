# COLOR-GAME

A polished, browser-based take on the classic Filipino *perya* **Color Game**: bet on colours, roll three colour dice, and win.

**Play:** open `index.html` in any modern browser. No build step and no dependencies. You can also serve the folder from any static host, such as GitHub Pages.

## Rules
- Pick a chip (10 / 50 / 100 / 500 / 1K) and tap colours to bet. Right-click or long-press a colour to take a chip back.
- Hold **ROLL** (or Space) to shake the dice cup, then release to throw the dice down the chute. A tap also works. Shaking changes how hard the dice fly, never the odds.
- Three dice land. Each die showing your colour pays your bet once more: 1 match pays 1:1, 2 pays 2:1, 3 pays 3:1 (jackpot).
- No match loses the bet. If you go broke, you get a free refill. Play money only.

## Features
- 3D dice thrown from a shaker cup down a wooden chute, bouncing with dust puffs and tray shake, driven by unbiased `crypto` randomness
- Immersive table: spotlight while rolling, chasing marquee bulbs, a suspense slow-mo with drumroll when the first two dice match, and a JACKPOT / DOUBLE / WIN announcer
- Fairground crowd ambience that reacts to the roll (ooh, cheers, groans)
- Synthesized sound effects (Web Audio, no audio files), confetti, and animated payouts
- Undo, clear, double, and rebet; stats; colour-frequency chart
- **Winning colours history** of the last 100 rounds: each roll's colours, doubles and triples, your result, and the time. It also shows how many rounds each colour won and how long ago it last appeared (❄ marks a colour missing for 8 or more rounds). Click a colour to filter the list.
- Saves your balance and stats in the browser
- Keyboard: `1`–`6` bet, `Space` roll, `Backspace` undo, `R` rebet, `D` double, `C` clear, `←/→` chip, `M` mute, `H` help
- Responsive layout for phone and desktop; colour-blind-friendly symbols; respects reduced-motion settings
