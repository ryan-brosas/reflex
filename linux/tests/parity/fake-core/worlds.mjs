const fleet = (screen = 'bash-api.txt', sticky = false) => [
  {name: 'reflex', status: 'blocked', screen, sticky},
  {name: 'herdr', status: 'working'},
  {name: 'notes', status: 'working'},
  {name: 'api', status: 'idle'},
  {name: 'docs', status: 'idle'},
  {name: 'site', status: 'idle'},
]

const open = (kind, title, body, extra = {}) => ({post: {kind, title, body, dir: 'reflex', authorName: 'pi', authorKind: 'pi', ...extra}})

const feed = [
  open('decision', 'Ship the rail fix or wait for review?', 'The bead click fix is ready on a branch.', {options: [{key: '1', label: 'Ship it'}, {key: '2', label: 'Wait'}]}),
  open('review', 'Review the token change', 'web/app.js now sends the token in a header.', {authorName: 'claude', authorKind: 'claude'}),
  open('blocker', 'Tests are blocked on a missing fixture', 'api/tests/auth needs a user row.'),
  open('question', 'Which port should the dev server use?', '3000 is taken by the docs site.', {authorName: 'codex', authorKind: 'codex'}),
  open('update', 'Build is green again', 'All 212 tests pass.'),
  {...open('decision', 'Closed decision {n}', 'Done.'), times: 12, close: 'resolve'},
]

const withFleet = (posts, screen, sticky) => ({git: [], agents: fleet(screen, sticky), posts: [...feed, ...posts]})

const clock = 'Which side of the clock should the rail sit on?'

const closed = (how) => withFleet([{
  ...open('decision', clock, '', {pane: 'reflex'}),
  replies: [1, 2, 3].map((n) => ({author: 'reflex', authorKind: 'pi', body: 'note ' + n})),
  close: how,
}])

const pictures = (replies) => withFleet([{
  ...open('review', 'Where the beads stop on a narrow bar', 'Left or right of the clock, and where they stop before the tray.', {pane: 'reflex', media: ['left.png', 'right.png', 'fade.png']}),
  replies,
}])

const projects = () => ({
  git: ['reflex', 'api'],
  agents: [
    {name: 'plugin', dir: 'reflex/linux/plugin', status: 'working'},
    {name: 'web', dir: 'reflex/web', status: 'blocked', screen: 'bash-api.txt'},
    {name: 'web2', dir: 'reflex/web', status: 'working'},
    {name: 'reflex', dir: 'reflex', status: 'done'},
    {name: 'api', dir: 'api', status: 'working'},
    {name: 'tests', dir: 'api/tests', status: 'idle'},
    {name: 'cam', dir: 'cam-relay', status: 'working'},
    {name: 'dotfiles', dir: 'dotfiles', status: 'idle'},
    {name: 'notes', status: 'done'},
  ],
})

export const WORLDS = {
  fleet: withFleet([]),
  'ask-long': withFleet([], 'long-script.txt'),
  'ask-command': withFleet([], 'command.txt'),
  'ask-sticky': withFleet([], 'bash-api.txt', true),
  'ask-overwrite': withFleet([], 'overwrite.txt'),
  decision: withFleet([{
    ...open('decision', clock, 'The beads fit left of the clock or right of it. Left keeps them by the workspaces; right keeps them next to the tray. I tried both, the shots are attached.',
      {pane: 'reflex', dir: 'reflex/linux/plugin', media: ['notes.md', 'shot.png', 'report.pdf'], options: [{key: '1', label: 'Left of the clock', detail: 'by the workspaces'}, {key: '2', label: 'Right of the clock', detail: 'next to the tray'}]}),
  }]),
  'closed-resolve': closed('resolve'),
  'closed-dismiss': closed('dismiss'),
  'closed-snooze': closed('snooze'),
  video: withFleet([open('review', 'The rail with the beads left of the clock', 'Three clips: the beads landing, a waiting pulse, and done beads fading.', {pane: 'reflex', media: ['clip.webm', 'left.png', 'fade.png']})]),
  pictures: pictures([
    {author: 'user', body: 'Left reads better to me. The tray stays where it is.', media: 'left.png', mediaIndex: 1, mediaCount: 3},
    {author: 'reflex', authorKind: 'pi', body: 'Agreed. I will keep the beads by the workspaces and put the Ask glyph after them.'},
    {author: 'user', body: 'On the laptop the tray starts here, so leave a gap.', media: 'right.png', mediaIndex: 2, mediaCount: 3},
    {author: 'reflex', authorKind: 'pi', body: 'Done: the beads stop 12 px before the tray on narrow bars. It is on lane-rail.', media: 'right.png', mediaIndex: 2, mediaCount: 3},
  ]),
  'pictures-empty': pictures([]),
  projects: projects(),
  empty: {core: false, agents: []},
  clear: {agents: [{name: 'api', status: 'idle'}, {name: 'docs', status: 'idle'}]},
  pills: {
    git: ['reflex'],
    agents: [
      ...['w1', 'w2', 'w3'].map((name) => ({name, status: 'working'})),
      {name: 'web', dir: 'reflex/web', status: 'blocked', screen: 'bash-api.txt'},
      ...['d1', 'd2'].map((name) => ({name, status: 'done'})),
      ...[1, 2, 3, 4, 5, 6, 7, 8].map((n) => ({name: 'i' + n, status: 'idle'})),
    ],
  },
}
