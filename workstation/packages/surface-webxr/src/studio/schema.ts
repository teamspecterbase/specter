/** What the settings in an agent's files mean: words for the code editor's hints and completions. */
export interface Key { about: string; insert?: string; values?: string[]; keys?: Record<string, Key> }

const text = (about: string): Key => ({ about, insert: '""' });
const num = (about: string, value: number): Key => ({ about, insert: String(value) });
const flag = (about: string): Key => ({ about, insert: 'true', values: ['true', 'false'] });
const list = (about: string): Key => ({ about, insert: '\n  - ""' });
const trait = (about: string): Key => ({ about, insert: '0.5' });

const perBrain: Record<string, Key> = {
  temperature: num('How surprising it words things: 0 is steady, 1 is loose. Claude and OpenAI models ignore this.', 0.7),
  thinking_mode: flag('Let the model reason in private before it answers. Better on hard questions, slower on easy ones.'),
  max_context_tokens: num('How much of the conversation it works with on your own hardware, which also decides how much graphics memory the model takes. With an API it counts only under by_brain › api. What you choose in Settings comes first.', 32768),
  deliberate_max_tokens: num('The longest single reply, in tokens.', 4096),
  use_api_tools: flag('Hand the model its tools. Turn off only for a local model that cannot use them: the agent can then only talk.'),
  message_budget_per_turn: num('How many messages it may send while working on one request.', 12),
  tool_continuation_rounds: num('How many steps in a row it may take on one request.', 12),
};

export const CHARACTER: Record<string, Key> = {
  name: { about: 'What the agent’s memory is filed under. It cannot be changed here.' },
  created: { about: 'When it came to be. It knows its age from this.' },
  values: list('What it stands for, one line each.'),
  boundaries: list('What it will not do, one line each.'),
  personality: { about: 'Traits, reactions, way of talking and history.', keys: {
    core_traits: { about: 'Numbers from 0 to 1. They shift a little as the agent lives.', keys: {
      curiosity: trait('How strongly new things pull it in. Also how fast it gets restless.'), warmth: trait('How close it lets people come.'),
      assertiveness: trait('How firmly it holds its ground.'), humor: trait('How readily it jokes.'), openness: trait('How much it shares and tries.'),
      neuroticism: trait('How easily it is unsettled.'), conscientiousness: trait('How careful and thorough it is.'),
    } },
    behavioral_patterns: { about: 'What it does in certain situations.', keys: {
      conflict_response: text('When someone clashes with it.'), boredom_response: text('When nothing happens.'),
      affection_response: text('When someone is kind to it.'), criticism_response: text('When someone finds fault.'),
    } },
    voice: { about: 'How it talks.', keys: {
      vocabulary_level: text('The words it uses.'), sentence_style: text('How it builds a sentence.'), humor_style: text('The kind of jokes it makes.'),
      emotional_expressiveness: trait('How much feeling shows in its words.'), profanity: flag('Whether it swears.'), profanity_level: text('How much, if it does.'),
      quirks: list('Habits of speech it always keeps, one line each.'),
    } },
    backstory: { about: 'Where it comes from.', insert: '|\n  ' },
  } },
  drives: { about: 'What keeps it going.', keys: {
    curiosity_topics: list('What it comes back to on its own. It adds to these as it lives.'),
    attachment_threshold: num('How many real exchanges it takes before someone feels familiar.', 5),
    restlessness_decay: num('Seconds of quiet until it wants something to do.', 3600),
    initiative_cooldown: num('Seconds between two things it starts by itself.', 1800),
  } },
  cognition: { about: 'How it thinks.', keys: {
    deliberate_model: text('The local model to use while none is picked in Settings.'), reflex_model: text('The local model for quick reactions.'),
    always_deliberate: flag('Give every message its full attention, also a short hello.'),
    fast_deliberate_mode: flag('Use its character as written here. Off: the model first rewrites it as a self-portrait, which costs an extra call.'),
    system_prompt_char_limit: num('How long its instructions may get, in characters.', 14000),
    rolling_history_max_messages: num('How many messages it keeps word for word.', 200),
    history_message_char_limit: num('How much of one old message it keeps, in characters.', 4000),
    knowledge_recent_turns: num('How many turns it looks at to find matching knowledge.', 10),
    ...perBrain,
    by_brain: { about: 'The same settings, but only for one kind of brain.', keys: {
      api: { about: 'While it thinks with a provider such as Anthropic or OpenAI.', keys: perBrain },
      local: { about: 'While it thinks with a model on this computer.', keys: perBrain },
      private: { about: 'While it thinks on your own remote GPU.', keys: perBrain },
    } },
    history_compression: { about: 'How older turns are summarized.' },
  } },
  autonomy: { about: 'What it does without being asked.', keys: {
    enabled: flag('Whether it wakes up by itself.'),
    base_wake_interval_min: num('Shortest time between wakes, in minutes.', 60), base_wake_interval_max: num('Longest time between wakes, in minutes.', 180),
    min_cycle_gap_seconds: num('Never wake again sooner than this, in seconds.', 3600), max_cycles_per_hour: num('Most wakes in an hour.', 1),
    impulse_wake: flag('Wake on an impulse of its inner life.'), drive_wake: flag('Wake when a drive gets strong.'), conflict_wake: flag('Wake when something is unresolved.'),
    noise_wake: flag('Wake on a stray thought.'), desire_wake: flag('Wake when it wants something.'),
    allow_tool_calls_on_wake: flag('Whether it may use its tools when nobody is there.'),
    wake_session_max_rounds: num('How many rounds it may keep working once awake.', 1), wake_session_wall_seconds: num('How long one wake may last, in seconds.', 1200),
    wake_session_say_budget_per_round: num('How many messages it may send in each round.', 3),
  } },
  automations: { about: 'Things it can set up to repeat. Read when it starts.', keys: { enabled: flag('Whether it may.'), max_automations: num('How many at most.', 20) } },
  presence: { about: 'Where else it can be reached. Read when it starts.', keys: { tool_activity: flag('Show what it is doing while it works.'), platforms: { about: 'Telegram and others.' }, daemon: { about: 'How often it looks after its memory.' } } },
  embodiment: { about: 'Notes about how it moves. For people: nothing reads them yet.' },
  tools: { about: 'Which tools it has. Read when it starts.' },
  mcp_servers: { about: 'Tool servers it connects to. Read when it starts.' },
  firecrawl: { about: 'Reading web pages through Firecrawl. Read when it starts.' },
};

export const BODY: Record<string, Key> = {
  name: text('What it is called in the scene.'),
  description: text('One line about it, for the agent list.'),
  model: { about: 'The 3D character: a .glb or .fbx file in this agent’s folder.', insert: 'models/' },
  usePrivateModel: flag('Whether a character of your own in models/private is used instead of the model above.'),
  scale: num('Its size. 1 is as the model was made.', 1),
  look: { about: 'Color for a model without one of its own.', keys: { color: { about: 'The color, such as "#8f7f75".', insert: '"#8f7f75"' }, roughness: num('0 is shiny, 1 is matte.', 0.7) } },
  motion: { about: 'How it moves.', keys: {
    source: { about: 'stream makes every movement live; clips plays animations from the model.', insert: 'stream', values: ['stream', 'clips'] },
    pinRoot: flag('Keep it on its spot while it moves.'),
  } },
  animationPack: { about: 'Animations for a body that uses clips.', insert: 'standard' },
  behaviorPack: { about: 'What the body does by itself.', insert: '\n  - look-at-user' },
  behaviors: { about: 'Behaviors of your own, written out here.' },
  voice: { about: 'How it sounds. A voice picked in the list counts more until this is changed.', keys: {
    provider: { about: 'edge is free, cartesia needs a key.', insert: 'edge', values: ['edge', 'cartesia', 'openai', 'browser'] }, voice: text('The name of the voice.'),
    speed: num('How fast it speaks, from 0.5 to 2.', 1),
  } },
  toolSurfaces: { about: 'Where its panels show up.', insert: '\n  - floating-card' },
  binding: { about: 'What thinks for this body.', keys: {
    type: { about: 'entity is an agent with memory and a character; openai is a bare model with the text below.', insert: 'entity', values: ['entity', 'openai'] },
    model: text('The model, for the openai type.'), options: { about: 'More for the connection.', insert: '{}' },
    system: { about: 'What it is told about having this body.', insert: '|\n  ' },
  } },
  memory: { about: 'A folder of notes for a body without an agent behind it.', keys: { path: { about: 'The folder, inside this agent’s own.', insert: 'memory' } } },
};

/** The settings that fit at a place in the file. */
export function keysAt(schema: Record<string, Key>, path: string[]): Record<string, Key> | null {
  let here: Record<string, Key> | undefined = schema;
  for (const step of path) here = here?.[step]?.keys;
  return here ?? null;
}
export function keyAt(schema: Record<string, Key>, path: string[]): Key | null {
  return keysAt(schema, path.slice(0, -1))?.[path.at(-1) ?? ''] ?? null;
}

/** Which settings a line sits under, going by how far lines are indented. */
export function pathAt(lines: string[], index: number, indent = lines[index]?.search(/\S|$/) ?? 0): string[] {
  const path: string[] = [];
  for (let i = index - 1, want = indent; i >= 0 && want > 0; i--) {
    const m = /^(\s*)([\w.-]+|"[^"]+"):(\s|$)/.exec(lines[i]);
    if (m && m[1].length < want) { path.unshift(m[2].replace(/"/g, '')); want = m[1].length; }
  }
  return path;
}
