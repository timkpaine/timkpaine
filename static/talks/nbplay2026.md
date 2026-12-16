# nbplay 2026: how it works

Speaker notes for `nbplay2026.html`, ordered from the top layer down. Facts were checked against nbplay `main` at 1e384cc, transports 0.12.4, spaday 0.14.x and anywidget 0.11.0. Paths are in the nbplay repo.

Before presenting: the deck says "57 elements" twice (the "Elements are plain Lit components" slide and the spaday tile). The bundle defines 53: 52 `nbplay-*` elements plus `nbplay-wire`.

## In one paragraph

Each nbplay widget is a Python object with two pydantic models: **config**, which Python owns (tempo, patterns, synth settings), and **status**, which the browser owns (playing, position, held notes). transports keeps each widget's models identical in Python and the browser. spaday renders the widget's web component and binds the models' fields to the element's properties. In the browser, every element with the same `sessionId` joins one shared object, the **session bus**. The bus holds the session's `AudioContext`, the mixer's Web Audio graph, a registry of instruments by track, and a single clock based on the audio hardware's time. Sequencers, the launcher and the timeline schedule notes against that clock and play them on the track's instrument. Python never keeps time: it edits the document, mirrors what the browser reports, and asks the browser to play or stop.

## The layers

| Where | What | Owns |
| --- | --- | --- |
| Python | Widget classes (`nbplay/widget.py`), pydantic models (`nbplay/models.py`), `Session` | the document: every setting, pattern and clip |
| The wire | One transports session per widget, over a comm, WebSocket or `postMessage` | nothing; it carries patches, proposals and commands |
| Browser: spaday | The runtime that mounts the widget's tree and applies bindings | the local copy of each model |
| Browser: nbplay elements | Lit elements (`js/src/ts/components/`): properties in, events out | what the user is doing right now |
| Browser: session bus | `globalThis.__nbplay[sessionId]` (`js/src/ts/session.ts`) | time, the audio graph, who plays which track |
| Browser: Web Audio | Voices, channel strips, effects, the master bus | the sound |

The split to remember: **Python holds the document, the browser holds time.**

## 1. Python: widgets and the session

- **A widget is four declarations** (`InstrumentWidget` subclasses):
  - `TAG`: the custom element to render, e.g. `nbplay-synth`;
  - `CONFIG_MODEL`: the config model;
  - `STATUS_MODEL`: the status model, if the browser owns any state;
  - `CONFIG` / `STATUS`: maps from Python field names to the element's property names (`current_step` → `currentStep`).
- **Config validates on every write.** `_Validated.__setattr__` validates the assignment; `config.update(**fields)` validates several fields at once. Derived fields are computed by validators: for example, the synth's waveform preview is rendered by nbplay's Rust oscillators and sent as bytes.
- **Methods edit config only.** `drums.set_row(0, [0, 4, 8, 12])` builds a new pattern and assigns `config.pattern`. A method never writes status.
- **`Session` is the studio.** It owns a transport, a mixer, a timeline, a clip launcher and a MIDI router, and `add_track()` adds a track. A track is a mixer channel plus an optional sequencer and sound source, all given the same `session_id` and `channel_index`.
- **The session keeps its widgets consistent in Python** with `widget.on_change(...)` listeners:
  - `bpm`, the time signature and the theme are written to every widget;
  - when the browser changes the transport's tempo, the session copies it to every widget;
  - mute and solo are mirrored between the timeline lanes and the mixer channels by channel index;
  - the transport's undo and redo requests call `session.undo()` / `session.redo()`.
- **Undo** is `History` (`nbplay/history.py`): a stack of config changes across the session's widgets, with changes less than 0.3 s apart grouped into one step.
- **Save and load** write a `.nbplay` zip: `session.json` with every widget's config, plus `samples/` (sampler PCM) and `clips/` (recorded audio). Status is not saved: it is what the browser is doing at the moment.

## 2. The wire: transports, one session per widget

- Each widget hosts its config and its status in **its own transports session**.
  - They can't share one: a connecting browser takes ownership of every browser-owned field in the session it joins.
- **Python → browser.** Assigning `synth.config.cutoff = 600` produces a patch, `{'rev': 8, 'ops': [{'Set': {'path': [{'Key': 'cutoff'}], 'value': ...}}]}`. Every connected browser applies it.
- **Browser → Python, config.** An edit to a Python-owned field is a **proposal**. transports applies it with `setattr`, so pydantic validates it. A valid value goes back to every browser as an ordinary patch; an invalid one is rejected, and only the browser that proposed it is told.
- **Browser → Python, status.** The browser owns these fields, so its writes are applied directly. Python sees them in `widget.status` and through `on_change`, but cannot assign them.
- **Commands.** Python can't write browser-owned state, so `session.play()` sends a command, `Session.command(status_id, "is_playing", True)`. The browser carries it out and acknowledges it, and the new status arrives as a normal patch.
- **Batching.** Outbound patches are sent by an adaptive flush loop, every 10 ms when quiet and up to 250 ms under load. Two writes to the same browser-owned field in one flush arrive as the last one. That's fine for a position but wrong for undo, so the transport flushes after each undo or redo request.
- **Binary data** (samples, recorded audio, waveform previews) goes in buffers alongside the JSON frames.
- **Codecs.** Each connection picks JSON or MessagePack; transports also has CBOR and lets you register your own.

## 3. The browser tree: spaday and the elements

- **The tree.** `widget.tree()` builds a spaday tree: the instrument element plus an `nbplay-wire` element. Each element property in the `CONFIG` / `STATUS` maps is bound to a model field.
- **Bindings run in the browser.** When a patch arrives, spaday updates its store and sets the bound properties on the element. There's no round trip to Python.
- **Elements never call into a model.** They react to property changes and report what the user did as events:
  - `nbplay-set {values}` for config edits (becomes a proposal);
  - `nbplay-status {values}` for browser-owned state (becomes a status patch);
  - `nbplay-request {name}` for asks.
- **An element sets its own property before emitting**, because spaday reads the bound property when the event fires.
- **Commands.** `nbplay-wire` gets the transports client from spaday's wire context, receives commands, calls `element.command(field, value)` and acknowledges them.
- **Render order.** spaday mounts the tree first and applies bindings afterward, so an element gets its `sessionId` after it connects. Elements therefore join the bus in Lit's `updated()` when `sessionId` arrives, not in `connectedCallback`.
- **One component package.** The elements ship as one JS bundle and one stylesheet, found by spaday through the `nbplay` entry point. The slides load the same bundle.

## 4. Between widgets in the browser: the session bus

`globalThis.__nbplay[sessionId]` is one plain object per session, shared by every element with that `sessionId`. Elements without a `sessionId` get a private clock and play on their own.

| Field | Put there by | Used for |
| --- | --- | --- |
| `audioCtx` | the first element that needs it (`ensureBusAudioContext`) | the session's single `AudioContext` |
| `channels`, `masterGain`, `returns`, `plugins` | the mixer (`mixer_bus.ts`) | the audio graph: per-track gain, pan, inserts, sends, meters; return buses; master effects |
| `instruments[ch]` | synths, samplers, drum machines | `scheduleNote(note, velocity, at, duration)` and `startNote(...)` for track `ch` |
| `clock` | the first element that asks | the shared timeline (section 5) |
| `claims[ch]` | sequencers, launcher, timeline | which player has track `ch` right now |
| `inputs[ch]`, `noteListeners`, `midiIn` | arpeggiators, keyboards, the MIDI router | live input |

- **Whoever renders first creates the bus.** There's no fixed load order.
- **The mixer may render last.** It announces itself with an `nbplay-bus-ready` event, and instruments register then. A synth plays into its track's channel (`bus.channels[ch].gain`), or the master if that channel doesn't exist yet.
- **No instrument on a track?** The sequencer falls back to a built-in oscillator.
- **Lookups happen per note.** The scheduler looks up the instrument and the mixer channel at every step, so a mixer or synth that appears during playback starts getting notes immediately.
- **One player per track** (#177). A track can be fed by a launched clip, the timeline, or its sequencer. They claim the channel in that order of priority. A player that loses keeps advancing on the grid without making sound, so when it gets the track back it's in time.
- **One engine per launcher** (#178). If the same launcher widget is displayed twice, the views share an `engineKey`. One view runs the schedulers and the queue; the others draw its state and forward clicks to it. If that view is removed, the next one takes over.

## 5. Time: one clock per session

- **`SessionClock` is derived from `AudioContext.currentTime`**, the audio hardware's clock, not from JS timers.
  - It stores an origin (beat, time) and the tempo; the current beat is `originBeat + (now - originTime) * bpm / 60`.
  - Its methods: `beat()`, `beatAt(time)`, `ctxTimeAt(beat)`, `play()`, `stop()`, `seek()`, `setTempo()`, `setLoop()`, `subscribe()`.
  - Each is idempotent and notifies subscribers only when something changed.
- **Everything subscribes to it:** the transport, sequencers, the drum machine, the launcher, the timeline, the arpeggiator and the metronome. Pressing play anywhere calls `clock.play()`, and every subscriber starts.
- **Tempo.** The first element to join a clock sets its tempo. A later one adopts the clock's tempo and writes it back to its own config, so Python learns it too. A tempo change re-anchors the origin, so the position doesn't jump.
- **If the `AudioContext` changes** (for example, the mixer's arrives after play started), the clock re-anchors so the beat continues smoothly.
- **The beat grid is absolute.** A beat is a quarter note everywhere; a bar is `num * 4 / den` beats (3 in 6/8). Step *n* of a sequencer falls on the same beat no matter when the sequencer joined, so loops and late joiners stay in time. At a loop's end, the cursor moves to the first step at or after the loop start.
- **Lookahead scheduling** (`scheduler.ts`):
  - A JS timer wakes about every 25 ms, and its timing jitters.
  - Each time, it schedules every note due in the next 100 ms at its exact audio-clock time with `ctxTimeAt(beat)`.
  - Web Audio starts the sound at that time, so the timer's jitter doesn't reach the audio.
  - Swing and groove are offsets added to each step's time.

## 6. The browser APIs: Web Audio, Web MIDI and recording

Every sound, every MIDI message and every recording happens in the browser, through standard Web APIs. nbplay has no native audio code in the browser, no plugins and no AudioWorklet yet.

### Web Audio

- **One `AudioContext` per session**, on the bus. Its `currentTime` is the clock (section 5), and its graph is the mixer.
- **Browsers start an `AudioContext` suspended** until a user gesture. Elements call `resume()` when the user interacts with them.
- **The signal chain:** instrument voice → track channel (`GainNode`, `StereoPannerNode`, insert effects) → sends to return buses → master `GainNode` → master effects (usually a limiter) → `destination`.
- **Instruments are built from native nodes** (`voices.ts`, `sampler_engine.ts`):
  - synth voices: `OscillatorNode`s through a `BiquadFilterNode` with gain envelopes, plus an LFO oscillator;
  - FM voices: oscillators modulating each other's frequency;
  - drum hits: synthesized from oscillators and filtered noise, or sampled;
  - the sampler: `AudioBufferSourceNode`s with pitch (playback rate), zones and slices.
- **Every note is scheduled ahead** with `start(time)` / `stop(time)` and parameter automation (`setValueAtTime`, `linearRampToValueAtTime`) at audio-clock times. That is what makes the lookahead scheduler work.
- **Each of the 11 effects is a small node graph** (`mixer_bus.ts`):

  | Effect | Nodes |
  | --- | --- |
  | EQ | three `BiquadFilterNode`s (low shelf, peaking, high shelf) |
  | filter | `BiquadFilterNode` |
  | distortion | `WaveShaperNode` with a tone filter |
  | delay | `DelayNode` with a feedback gain |
  | chorus | a short `DelayNode` modulated by an LFO oscillator |
  | phaser | a chain of all-pass `BiquadFilterNode`s modulated by an LFO |
  | tremolo | a gain modulated by an LFO |
  | reverb | `ConvolverNode` with an impulse response generated in code |
  | compressor, limiter | `DynamicsCompressorNode` |
  | gain | `GainNode` |

- **Meters and the spectrum analyzer** read `AnalyserNode`s at about 30 frames per second.
- **Loading audio:** a dropped or uploaded file is decoded with `decodeAudioData`. WAV comes from Python as float32 PCM; MP3 and OGG are decoded in Python with the optional `soundfile`.

### Web MIDI

- **Access:** `navigator.requestMIDIAccess({ sysex: false })` (`midi_access.ts`). The settings, MIDI keyboard, MIDI router and MIDI output elements each use it. The browser asks for permission once per site.
- **Ports:** the port lists update when a device is plugged in or removed (`statechange` on the `MIDIAccess`).
- **Input:** `midimessage` events on the chosen input ports. The MIDI router matches each message's port, MIDI channel and note range to a track:
  - note-on calls `instruments[ch].startNote()`, which returns a release function;
  - note-off calls that function, so it ends exactly the voice it started;
  - CC is reported to Python as status, where MIDI learn maps it to a config field.
- **Output:** `MIDIOutput.send(bytes, timestamp)`. The MIDI output element converts the audio-clock time of each note to a `performance.now()` timestamp, so outgoing notes are scheduled on the same clock as the audio.
- **MIDI clock:** the MIDI output can send clock (`0xF8`, 24 per quarter note) to drive hardware, and the MIDI keyboard can follow an external device's clock.
- **Browser support:** Chrome, Edge and Firefox have Web MIDI. Safari does not, so MIDI features are missing there and everything else works.
- **The computer keyboard** is one more note input, through the same routing as a MIDI port.

### Recording and other APIs

- **Microphone and line input:** `getUserMedia`. A `MediaRecorder` records the stream, both for the timeline's audio tracks and for sampler capture. With monitoring on, a `MediaStreamAudioSourceNode` also plays the input through the track's mixer channel.
- **Bounce** (`session.bounce()`, #213):
  1. The master bus is tapped into a `MediaStreamAudioDestinationNode`.
  2. A `MediaRecorder` records it while the song plays in real time.
  3. The result is decoded with `decodeAudioData` and encoded as WAV in the browser.
  4. The WAV bytes go to Python in `transport.bounced`.
- **Web Workers and `postMessage`:** the standalone page runs Python (Pyodide) in a Worker and uses `postMessage` as the transports wire. Audio and MIDI stay on the main thread, in the elements.
- **Custom elements and CSS custom properties:** every element is a standard web component, and themes are `--nbplay-*` variables.

## Following one action end to end

### Python sets a value: `synth.config.cutoff = 600`

1. The config model validates 600.
2. transports sends a patch on the synth's session.
3. spaday applies it and sets `cutoff` on `<nbplay-synth>`.
4. The next note uses the new cutoff.

### A knob is turned in the browser

1. The element sets its `cutoff` property and fires `nbplay-set`.
2. spaday sends a proposal.
3. Python validates it, then `on_change` listeners and `History` run.
4. The confirmed value goes back to every connected browser.

### `session.play()`

1. Python sends a command to the transport's browser-owned `is_playing` field.
2. `nbplay-wire` delivers it, and the transport calls `clock.play()`.
3. Every element on the session's clock starts on the same beat.
4. Each element reports `is_playing` and its position as status, and Python mirrors them.

### Tempo changed on the transport in the browser

1. The transport calls `clock.setTempo()`, which re-anchors the clock.
2. Every subscriber reschedules from the next step.
3. The transport also fires `nbplay-set {bpm}`.
4. Python's `Session` sees the transport's `bpm` change and writes it to every widget, so the saved document matches what you hear.

### A step plays

1. The sequencer's 25 ms timer finds step 5 due in 60 ms.
2. It checks `claims[ch]`: no launched clip or timeline clip has the track.
3. It looks up `bus.instruments[ch]` and calls `scheduleNote(note, velocity, ctxTimeAt(step5Beat), duration)`.
4. The synth builds a voice into `bus.channels[ch]`, and Web Audio starts it at that time.

### A key on a MIDI keyboard

1. The browser's Web MIDI handler gets note-on.
2. The router matches the port, MIDI channel and note range to a track, then calls `instruments[ch].startNote()`. The voice starts immediately.
3. Note-off calls the release function the voice returned.
4. Python is only told about it as status (the last event).

## Questions about how it works

**How do you keep the different widgets in sync?**
There are three mechanisms, each for a different kind of state:

- transports keeps each widget's own models the same in Python and the browser;
- in the browser, the widgets of a session share the session bus: one clock, one audio graph and one instrument registry;
- in Python, the `Session` copies shared settings (tempo, time signature, theme, mute/solo) between widgets with `on_change` listeners.

Play, stop, seek and tempo move between widgets in the browser through the clock; Python only mirrors the result.

**Isn't a global object fragile?** It's one object per `sessionId`, not one for the whole page. Two sessions on a page don't interact, and a widget with no session gets its own private clock. Every field is created on first use, so render order doesn't matter.

**What's the source of truth?**

- Python's config is the document: settings, patterns and clips.
- The browser's status is what's happening right now: playing, position, held notes.
- The session clock is the truth about time.

Every field has exactly one owner.

**Why does each widget get its own transports session?** A browser that connects to a session becomes the owner of all its browser-owned fields. If two widgets shared a session, a browser showing one of them would own the other's status too.

**How does Python know what's playing?** The browser writes status: `is_playing`, `current_step`, `bar_number`, active notes, the last event. Python reads `widget.status` or registers `on_change`. That information arrives on the flush loop, 10 to 250 ms behind the sound, which is fine for display and logic but not for timing.

**Why can't Python just set `is_playing = True`?** It's a browser-owned field. Writing it from two sides is what raced in the early traitlets version. Python sends a command instead, the browser carries it out, and the result comes back as status.

**What happens when an edit is invalid?** pydantic rejects the proposal, only the browser that sent it gets the error, and the element shows the last confirmed value again. Python-side edits raise a `ValidationError` immediately.

**How is timing kept tight when JavaScript timers are unreliable?** Notes are never played "now" from a timer. A 25 ms timer schedules each note up to 100 ms ahead at an exact `AudioContext` time, and Web Audio's own clock starts it.

**What if the kernel is busy running a long cell, or dies?** The music keeps playing: the clock, the scheduling and the audio are all in the browser. Edits made in the browser queue up or stop reaching Python. In the Pyodide page, Python runs in a Web Worker in the browser, so there's no separate kernel to lose.

**How does a sequencer know which instrument to play?** By track number. The sequencer and the synth on a track share `session_id` and `channel_index`. The synth registers in `bus.instruments[channel_index]`, and the sequencer looks it up at every step.

**What if the mixer isn't displayed, or appears late?** Without a channel, instruments play into the master gain; with no instrument, sequencers use a built-in oscillator. When the mixer renders it fires `nbplay-bus-ready` and the other elements reconnect. The clock re-anchors if the `AudioContext` changes.

**Why don't a clip, the timeline and the sequencer all play the same track at once?** Claims. Each track has one player at a time, with a fixed priority: launched clip, then timeline, then sequencer. A player that loses keeps counting silently, so when it gets the track back it's in time.

**What if the same widget is displayed in two cells?** Each view is its own transports client, and each renders the same state. For the launcher, the views elect one engine (#178), so its clips aren't scheduled twice. A widget's browser-owned fields have one owner at a time.

**How does a widget that's added later get in time?** It joins the existing clock and takes its tempo, and its steps are on the absolute beat grid. Its next step lands on the same beat as everyone else's.

**What's actually sent over the wire?** Incremental patches with revision numbers, encoded as JSON or MessagePack, with binary buffers for audio. Moving a fader sends one small `Set` op, not the whole mixer.

**How does undo work?** `History` records config changes across the session's widgets and groups changes less than 0.3 s apart. The transport's undo button writes a status request with a unique token; Python sees it and calls `session.undo()`; the restored config goes back to the browser as patches.

**How do save and load work?** `session.save(path)` writes `session.json` with every widget's config, plus the binary samples and clips, to a zip. `Session.load(path)` rebuilds the widgets. In the served app, save is a download and load is an upload, after which the server swaps the session in place.

**Does the Rust run in the browser?**

- transports and spaday run their Rust cores as wasm in the browser.
- nbplay's elements are TypeScript over Web Audio; nbplay's Rust runs in Python, for example to render the synth's waveform preview.
- In the Pyodide app and JupyterLite, nbplay's Python extension is itself compiled to wasm.

**How is the web app different from the notebook?** Only the wire.

- In a notebook, each widget's transports session uses the widget comm.
- In the served app (`python -m nbplay.app`), each widget gets its own WebSocket; the page arranges the same trees in dockable panels.
- In the Pyodide page, Python runs in a Web Worker and frames go over `postMessage`.

The widgets, elements, bus and clock are the same in all three.

**Can two people use one session?** For state, yes: in the served app, two browsers see the same config, and an edit from either is validated and sent to both. For audio, no: each browser plays on its own `AudioContext` clock, and nothing syncs clocks across machines (Ableton Link is on the roadmap).

**Does it use CRDTs?** No. Each field has one owner, which suits a song with one source of truth. transports has CRDTs and shared models for apps with many concurrent writers.

**How do you test timing?** Playwright specs render audio with `OfflineAudioContext` and measure it. There are separate unit tests for the clock and scheduler, and host tests drive JupyterLab and Voilà with a live kernel.

**How would I add an instrument?**

1. Write a Lit element: properties in, `nbplay-set` / `nbplay-status` out. Register `instruments[ch]` on the bus in `updated()`.
2. Add a config model, and a status model if the browser owns any state.
3. Add a widget class with `TAG`, the models, and the `CONFIG` / `STATUS` maps.
4. Ship it in a spaday component package.

**What is the latency?** Whatever Web Audio's output gives, typically tens of milliseconds (`baseLatency` plus output latency). The scheduler's 100 ms lookahead affects when an edit to a pattern is heard, not live playing: live notes start immediately. Python adds nothing, because nothing time-critical goes through it.

**Why Web Audio and not audio from Python or Rust?** The speakers are on the browser's machine, and the kernel may be remote, busy or holding the GIL. Web Audio runs its graph on a real-time audio thread outside JavaScript, and its clock is the hardware's. The Rust core does have native output (cpal) and MIDI input (midir) for use outside the browser.

**Why native nodes and no AudioWorklet?** Native nodes cover every instrument and effect so far, run off the main thread, and need no custom DSP code. AudioWorklet (custom DSP in a worklet) is on the roadmap for plugins written in Python.

**Why does nothing play until I click?** Browsers keep an `AudioContext` suspended until a user gesture. The first click on any element resumes the session's context.

**Does it work in Safari?** Audio, yes. Web MIDI, no: Safari doesn't implement it, so MIDI ports are empty there. Chrome, Edge and Firefox support it.

**How is outgoing MIDI timed?** The same way as audio. The MIDI output element converts each note's audio-clock time to a `performance.now()` timestamp and passes it to `MIDIOutput.send()`, so the browser sends it at that moment. It can also send MIDI clock to drive hardware.

**Do MIDI notes go through Python?** No. A note goes from Web MIDI to the router to the instrument's `startNote()`, all in the page. Python only sees the last event as status, and CC values for MIDI learn.

**How do meters and the spectrum analyzer work?** `AnalyserNode`s on each channel and the master, read about 30 times a second in the browser. None of it goes to Python.

## How the deck works

- **Live elements.** The slides load `nbplay2026/nbplay.js` and `nbplay2026/nbplay.css`, copies of the nbplay bundle and stylesheet. Re-copy them if the elements change.
- **There's no kernel on the page.** On the synth slide, the patch buttons and the log stand in for Python: a button sets what a patch would set, and a knob edit logs a proposal and gets a simulated answer.
- **One session across slides.** The transport, drums, sequencer, synths, keyboard, arpeggiator and mixer demos share `sessionId: "studio"`. That's the session bus in action: music started on the transport slide keeps playing on the mixer slide, and muting the drums on the mixer silences them. The opening drum machine has no session, so it runs on its own private clock.
- **Keys go to the demos.** `keyboardCondition` keeps reveal from reacting to keys typed inside a `.demo`.
- **The piano roll is a screenshot.** Its pointer math ignores CSS scaling, so clicks land in the wrong cell when reveal scales the slide.
- **The embedded app** is an iframe of the GitHub Pages build (`allow="midi; autoplay"`, `data-preload`). It takes about 30 s to load the first time, so open that slide early.
- **Before presenting,** click once on a demo so the browser allows the `AudioContext` to start.
- **Section slides** are generated from the `AGENDA` list in the script before `Reveal.initialize`.
