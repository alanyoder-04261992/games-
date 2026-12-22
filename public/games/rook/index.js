// Rook for the Game Center. This file is the game's "manifest": everything the Game Center
// needs to list it, set it up, run it on the host, and seat computer players.
import * as R from './engine.js';
import { chooseAction, LEVELS } from './ai.js';
import { ROOK_TILE as TILE } from './tile.js';


export default {
  id: 'rook',
  version: '2.11', // shown on the home tile; bump it whenever you improve the game (2.11: a better-looking table)
  // shown once per device, the first time Rook opens after this update (core/app.js showNews)
  news: {
    id: '2.11',
    title: 'New in Rook',
    items: [
      'A better-looking table: deep green cloth with a gold medallion, a walnut rail with brass trim, and warmer lamp light. The cards are the same ones you know.',
      'Your hand is brighter, and yellow cards are easier to read on the table.',
      'The card winning the trick has a cleaner gold glow, and the bid, trump and dealer coins have brass rims.',
    ],
  },
  sameDevice: 'private', // pass and play: several people on one device (hands are hidden: a cover screen between people)
  name: 'Rook',
  tagline: 'The classic trick-taking bidding game for four.',
  description:
    'Two teams of partners bid for the nest, name trump with the first lead, and race to 1000. Bird card, solo 400 and 800 bids, smart computer partners.',
  seats: 4,
  seatLabels: ['South', 'West', 'North', 'East'],
  // the first friend to join sits across from the host as their partner
  joinOrder: [2, 1, 3],
  teams: [
    [0, 2],
    [1, 3],
  ],
  players: '1–4 players',
  tile: TILE,
  accent: '#2f8f5b',
  options: [
    {
      key: 'lowCards',
      label: 'Deck',
      type: 'select',
      default: true,
      choices: [
        { value: true, label: '45 cards (no 2, 3, 4)' },
        { value: false, label: '33 cards (no 2, 3, 4, 6, 7, 8)' },
      ],
    },
    {
      key: 'bird',
      label: 'Bird',
      type: 'select',
      default: 'middle',
      choices: [
        { value: 'middle', label: 'Trump between 10 and 11' },
        { value: 'high', label: 'Highest trump' },
        { value: 'low', label: 'Lowest trump' },
      ],
    },
    {
      key: 'winScore',
      label: 'Play to',
      type: 'select',
      default: 1000,
      choices: [
        { value: 500, label: '500 (quick)' },
        { value: 1000, label: '1000' },
        { value: 1500, label: '1500 (long)' },
      ],
    },
  ],
  botLevels: Object.fromEntries(Object.entries(LEVELS).map(([k, v]) => [k, v.label])),

  engine: {
    setup: ({ seed, options }) => R.setup({ seed, options }),
    actors: R.actors,
    legal: R.legal,
    check: R.check,
    apply: R.apply,
    view: R.view,
    redact: R.redact,
    isOver: (s) => s.phase === 'over',
    // "Claiming": when the leader is sure to take every trick, the round plays itself out.
    claim: (s) => (R.canClaim(s) ? s.round : null),
    claimActive: (s, round) => s.phase === 'play' && s.round === round,
    // the leader lays the hand down: every trick left is played at once, all cards shown together
    claimMove: (s, seat) => {
      if (s.phase !== 'play') return null;
      if (s.turn === seat && R.check(s, seat, { type: 'claim' }) === null) return { type: 'claim' };
      return { type: 'play', card: R.claimPlay(s, seat) };
    },
  },

  bot: {
    choose: (view, legal, level) => chooseAction(view, legal, level),
  },

  // How long the host waits before a computer player moves (ms at Normal speed), so people
  // can follow along and the animations finish.
  pace(state, event, prev) {
    if (!event || event.type === 'start') return 2600;
    if (state.phase === 'score') return 350;
    if (prev && state.round !== prev.round) return 2600;
    if (prev && state.tricks?.length > (prev.tricks?.length || 0)) return 1900;
    if (prev?.phase === 'play' && state.phase !== 'play') return 1900;
    if (state.phase === 'discard' && prev?.phase !== 'discard') return 1500;
    if (state.phase === 'play' && prev?.phase !== 'play') return 1300;
    if (state.phase === 'bid' || state.phase === 'gift') return 950;
    return 820;
  },

  styles: [new URL('./rook.css', import.meta.url).href],
  ui: () => import('./ui.js'),
};
