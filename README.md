# COLOR-GAME

An immersive 3D version of the Filipino *perya* **Color Game**. Shake the dice cup, throw three plain colour dice down the wooden chute, and watch where they land. There's no betting: it's just the game.

**Play online:** https://haime-prog1.github.io/COLOR-GAME/

**Install it like an app:** open the link in Safari on iPhone, tap Share → *Add to Home Screen*. It launches full-screen with its own icon.

**Play locally:** open `index.html` in a modern browser (it loads three.js and cannon.js from cdnjs, so it needs an internet connection).

## How it plays
- Hold **ROLL** (or hold Space): the dice are scooped into the cup and rattle inside while you shake. Let go and the cup tips, pouring the dice down the chute. A tap works too.
- The dice slide down the chute, tumble across the felt, and settle. The colours that come up light up on the panels along the back rail.
- Two of a kind is a **Double**, three is a **Triple**. If the first two dice match, the last one rolls in slow motion with a drumroll.
- The **meme cat** (a small, cute 3D tabby wearing the real face from the meme photo) sits on a striped podium behind the back rail, right of the chute. It spins round and round while the dice roll, trembles during slow-motion suspense, and spins and hops faster on a Double or Triple.
- **Dress up the cat** with the 🐱 Cat button: party hat, crown, top hat, cowboy hat or beanie; shades or heart glasses; bow tie, bandana or gold chain; and 8 accessory colours (or *Surprise me*). The outfit is saved.
- **Music:** a mellow lounge loop between rolls and an upbeat dance loop while the cat spins (original tunes, synthesized in the browser). Toggle it with the 🎵 button or `N`.
- **History** keeps the last 100 rolls: each roll's colours, how often each colour has come up, how many rolls since each was last seen (❄ marks a colour missing for 8 or more), and a filter by colour.

## Under the hood
- Real-time 3D scene with three.js: a striped tent, string lights, a neon sign, a ferris wheel on the horizon, soft shadows, a camera that follows the throw, and drag or pinch to look around.
- Rigid-body physics with cannon.js. Each throw is simulated, then played back in sync with impact sounds, dust and camera shake.
- **Fair results:** each die's colour is drawn first with `crypto.getRandomValues`, and the die's faces are then recoloured so the face that lands on top shows that colour. The motion is fully physical, and every colour has exactly a 1 in 6 chance.
- All sound is synthesized with Web Audio: crowd ambience, cup rattle, dice clacks and thuds, drumroll, cheers.
- History and sound settings are saved in the browser.

Keyboard: `Space` hold to shake · `Enter` quick roll · `L` history · `C` dress up the cat · `M` sound · `N` music · `H` help
