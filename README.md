# Game Center

Card and board games to play with friends online or against computer players.
Plain HTML, CSS and JavaScript modules — no build step, hosts anywhere static files can go.

**Games**

- **Rook** — a full rebuild of the four-player trick-taking game with the house rules from the
  original app (45-card deck with the Bird, bids 100–200 plus solo 400/800, first lead names
  trump, 1000 to win). Animated dealing and tricks, original card art, Monte Carlo computer
  players, a coach, auto-play helpers and online play for up to four people.
- **Pinochle** — four-hand partnership Pinochle with a 48-card deck: bid from 250 in tens, name
  trump, pass cards with your partner, lay down meld (runs, arounds, marriages, the pinochle),
  then follow-suit-and-head-the-trick play for the counters. 1500 to win. Meld counted for you,
  original card art, a coach, and computer partners at three levels.
- **Euchre** — the classic partnership game for four: order up or turn down the up-card, name
  trump in round two, ride the right and left bowers, go alone for 4, euchre the makers for 2.
  Table options for 5/10/15 points, stick the dealer, and going alone. Animated dealing and
  tricks, original card art, computer players at three levels (Expert tries each card on many
  possible deals), a coach and online play for up to four people.
- **Hexstead** — an original island-settling game in full 3D (three.js): roll for timber, brick,
  wool, grain and stone, lay trails, raise homesteads and upgrade them to barns, trade with the
  table or the harbors, play almanac cards, and keep the bandit off your fields. Every tile,
  tree, sheep, house, barn, boat and die is modelled in code — no image or model files.
  Computer players at three levels, up to 8 players: 5–6 play on a 30-tile Big island and
  7–8 on a 37-tile Grand island, with "barn raising" so everyone can build between turns.
- **Broadside** — an original two-admiral naval battle on a 3D sea (three.js r187: reflective
  water, a sky with drifting clouds, bloom): hide your fleet, then trade shots. Shells arc in, misses throw up water columns, hits start fires, and sunk ships roll over
  and go down. 8×8, 10×10 or 12×12 seas; one shot a turn, chain fire or barrage; computer
  admirals that hunt down your remaining ships.
- **Roofline** — an original tile-drafting game for 2–4: take every shingle bundle of one color
  from a pallet in the lumber yard, stack them on your staging racks, and nail them onto a 5 × 5
  shed roof. Long runs score more, overflow lands in the gutter, and roof rows, columns, colors
  and ★ dormers pay bonuses. Computer roofers at three levels.
- **Shed Tycoon** — an original engine-building game for 2–4: take lumber, steel, glass, paint
  and shingles, build sheds, barns and garages from a three-tier order board, and let every
  building discount that material for good. Hold orders for cash, win over sales lots, and race
  to 12, 15 or 18 points. Computer builders at three levels.
- **Escape the Grind** — a 3D personal-finance board game for 1–4 players. Start in a job living
  paycheck to paycheck, buy rentals, shed lots, storage, businesses and stocks, and break out of
  the Grind once your passive income beats your expenses. Then buy your Dream on the Freedom Ring
  to win. Full 3D table (Three.js): walnut table, lamp lighting and soft shadows, rolling dice,
  glossy pawns, cards that fly up to the camera, coin stacks and miniature buildings for everything
  you own. Plays with mouse, touch, keyboard or a game controller (A choose, B back, Y statement,
  X camera, right stick orbit, triggers zoom, Start full screen).
  **Real-life economy** (advanced option): a market index runs through expansion, boom, slowdown,
  recession and recovery. Deal prices, buyer offers, business income and loan rates follow it, and
  a live stock market lets players buy the dip, sell the boom, and short stocks to profit from a fall.
- **Four in a Row** — a small, complete example of how a game plugs in, with a 3D board (three.js on WebGPU) and a flat one.
- **Chinese Checkers** — race your marbles across the star by stepping and chaining jumps. 2, 3, 4 or
  6 players (online or computer players at three levels), 10 marbles or a quick 6, and an option to
  play on for 2nd, 3rd… A 3D maple board with swirled glass marbles (three.js on WebGPU) or a flat
  one; your own point is always nearest you.
- **Coastal Dogfight** — a real-time 3D flight game: 1940s fighters over a 20 km coastline.
  Up to four pilots team up against waves of raiders (you pick how many per wave and how
  many waves) or fight a free-for-all. Phone touch controls, mouse aim, keyboard and gamepad.
  Details in [docs/DOGFIGHT.md](docs/DOGFIGHT.md).
- **Ridgeline Rally** — a real-time 3D racing game on Three.js r187: three country circuits
  (farmland, a lakeside at sunset, a wooded hollow), three cars, up to four drivers online
  plus computer cars, and a time trial against your own ghost. Phone touch controls, keyboard
  and gamepad. Details in [docs/RALLY.md](docs/RALLY.md).

## Rule books

Every game has an illustrated rule book: goal, setup, how a turn works, scoring, a worked
example, every table option, how to play it in this app, tips, a quick reference and a
glossary, with diagrams drawn in the game's own style. Open it from the **?** button at the
table, **Rule book** on the game's Options page, or **How to play** in the Single player /
Multiplayer pop-up. Each book is checked against the game's code; see
[docs/RULEBOOK.md](docs/RULEBOOK.md).

## Play insights (owner only)

A private dashboard at `/#/insights` shows who plays which games, how often and how long. It
needs the owner's key, set as `INSIGHTS_KEY` in Netlify. See [docs/INSIGHTS.md](docs/INSIGHTS.md).

## Versions, updates and graphics

- Each game's version (for example `v1.7`) is shown small in the corner of its home tile and
  on its options page. It goes up whenever the game is improved.
- When a new version is published while the site is open, a bar says what improved; tap it to
  reload. On phones you can also pull down on the home page to refresh.
- The 3D games draw with **WebGPU** (three.js `WebGPURenderer`), and switch to WebGL2 by
  themselves on devices that don't have WebGPU yet.

## Online play

Step-by-step instructions for hosts and players: [docs/PLAYING_ONLINE.md](docs/PLAYING_ONLINE.md) — also built into the app (home page link, or `/#/help`).

The host's browser runs the game; friends join with the table code (a new one each time, or
the host's own code that stays the same) or an invite link. A relay (`/api/ice`, see
[docs/PLAYING_ONLINE.md](docs/PLAYING_ONLINE.md)) lets players on strict networks connect.
Connections are peer-to-peer WebRTC through [PeerJS](https://peerjs.com), so there is no game
server to run or pay for.

- Empty seats are filled with computer players when the game starts.
- If someone drops, a computer player covers their seat after a few seconds; they get their
  seat back when they reconnect (refreshing the page rejoins automatically).
- The host can seat a newcomer in place of a computer player mid-game, remove players, and
  change speed and computer skill.
- Games save after every move. A host who closes the tab can reopen the table from the home
  page with the same code.

Keep the host's screen open — if the host's device sleeps, the table pauses.

## Rook helpers ("automation")

- **Coach** (light bulb): suggests a bid, picks cards to bury, highlights a good play.
- **Auto-play** when only one card is legal; **auto-continue** between rounds.
- **Sure tricks**: when the leader is certain to take the rest, the round plays itself out.
- **Autopilot**: hand your seat to the computer and take it back any time.
- Computer players: Easy, Normal and Expert. They only see what a real player could see,
  read voids and bids, and simulate many deals before each decision.

## Project layout

```
public/                 ← the website (deploy this folder)
  index.html
  css/center.css        Game Center look
  core/                 shell, rooms & networking, sound, helpers
  games/index.js        list of games
  games/rook/           Rook: engine.js, ai.js, ui.js, cards.js (art), rook.css, rules.html
  games/pinochle/       Pinochle: engine.js, ai.js, ui.js, cards.js (art), pinochle.css, rules.html
  games/euchre/         Euchre: engine.js, ai.js, ui.js, cards.js (art), euchre.css, rules.html
  games/hexstead/       Hexstead: engine.js, ai.js, geometry.js, scene.js (3D board), props.js (scenery),
                        surfaces.js (ground, sea, sky light, timber), ui.js, art.js
  games/escape-grind/   Escape the Grind: engine.js, ai.js, cards.js (decks, jobs), scene.js (3D),
                        textures.js (painted-in-code textures), ui.js (HUD, controller), escape.css
  games/broadside/      Broadside: engine.js, ai.js, scene.js (3D sea), ui.js, broadside.css, rules.html
  games/roofline/       Roofline: engine.js, ai.js, ui.js, roofline.css, rules.html
  games/shed-tycoon/    Shed Tycoon: engine.js, ai.js, ui.js, art.js, shed-tycoon.css, rules.html
  games/four-in-a-row/  example game
  games/dogfight/       Coastal Dogfight: play.html (the game), index.js, ui.js (frame bridge)
  games/rally/          Ridgeline Rally: play.html (the game), index.js, ui.js
  vendor/peerjs.min.js
  vendor/three/         three.js r187 (MIT), shared by every 3D game (WebGPU build + TSL, and
                        the classic build), + the add-ons they use (`npm run update-three`)
  core/updates.js       "update ready — tap to reload" bar and pull to refresh
tests/                  node --test
tools/                  local server, local PeerJS server, update-three, stamp-build (deploy)
docs/ADDING_A_GAME.md   how to add a game
```

## Run locally

```bash
npm install
npm start          # http://localhost:8080
npm test
```

## Deploy (Cloudflare Pages)

Connect the repository in Cloudflare Pages with:

- Build command: `node tools/stamp-build.mjs`
- Build output directory: `public`

Netlify picks this up from `netlify.toml` (publish directory `public`). Any other static host works the same way: publish the `public` folder.
The build command only writes `public/build.json` (this deploy's id and each game's version).
Pages that are open when a new deploy goes live use it to show **"Improved: Hexstead v1.8 —
Tap to reload"**. Without it the site works the same, just without that bar.

## Adding games

See [docs/ADDING_A_GAME.md](docs/ADDING_A_GAME.md).
