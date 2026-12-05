export interface CraftCategory {
  readonly id: string;
  readonly title: string;
  readonly items: readonly string[];
}

/**
 * 65-Concept Comic & Manga Visual Grammar Reference derived from the CollectorHub guide.
 */
export const CRAFT_CATEGORIES: readonly CraftCategory[] = [
  {
    id: 'visual-language',
    title: '1. Visual Language',
    items: [
      'Line art & ink weight',
      'Contour boundaries',
      'Character silhouettes',
      'Shape language (circle / square / triangle)',
      'Anatomy & proportions',
      'Facial micro-expressions',
      'Body language & tension',
      'Perspective & foreshortening',
      'Hatching, stippling & tonal hierarchy'
    ]
  },
  {
    id: 'composition-layout',
    title: '2. Composition & Layout',
    items: [
      'Panel dimensions & irregular polygons',
      'Frames, borders & bleed',
      'Gutter pacing & negative space',
      'Splash pages & double spreads',
      'Inset & overlapping panels',
      'Asymmetrical / modular grids',
      'LTR, RTL & vertical reading flows',
      'Broken frames & floating panels'
    ]
  },
  {
    id: 'movement-time',
    title: '3. Movement & Time',
    items: [
      'Speed lines & impact lines',
      'Motion blur & smear frames',
      'Repeated poses & slow motion',
      'McCloud: Moment-to-moment & Action-to-action',
      'McCloud: Subject-to-subject & Scene-to-scene',
      'McCloud: Aspect-to-aspect & Non-sequitur',
      'Ellipsis, time dilation & parallel timelines'
    ]
  },
  {
    id: 'text-sound',
    title: '4. Text & Sound',
    items: [
      'Dialogue, internal monologue & captions',
      'Speech, thought & whisper balloons',
      'Shouting, electronic & broken balloons',
      'Hand lettering & distorted typography',
      'Onomatopoeia integrated into art',
      'Visual silence (zero-text tension)',
      'Text-image contradiction'
    ]
  },
  {
    id: 'characters',
    title: '5. Characters',
    items: [
      'Design through personality',
      'Eye design & expression vocabulary',
      'Costume construction & props',
      'Distinctive gestures & movement',
      'Visual contrast between cast',
      'Chibi / super-deformed shifts',
      'Character deterioration & transformation'
    ]
  },
  {
    id: 'narrative',
    title: '6. Narrative',
    items: [
      'Conflict, escalation & climax',
      'Unreliable & subjective narration',
      'Visual metaphors & recurring motifs',
      'Foreshadowing & reader misdirection',
      'Parallel & nested storytelling',
      'Dream logic & stream of consciousness',
      'Ambiguity & unresolved endings'
    ]
  },
  {
    id: 'environment',
    title: '7. Environment',
    items: [
      'Geography & climate mood',
      'Architectural worldbuilding',
      'Urban density & infrastructure',
      'Culture, signage & everyday clutter',
      'Technology & machinery detail',
      'Atmospheric fog, rain & smoke',
      'Environmental storytelling without words'
    ]
  },
  {
    id: 'experimentation',
    title: '8. Experimentation',
    items: [
      'Invisible panel boundaries',
      'Time-space fusion (simultaneous eras)',
      'Metamorphic architecture',
      'Typography as physical architecture',
      'Mixed media, collage & photography',
      'Scale distortion by emotion',
      'Recursive & non-linear reading paths'
    ]
  },
  {
    id: 'publication',
    title: '9. Publication & Tonal Systems',
    items: [
      'Ligne Claire flat readable colour',
      'Noir / Sin City extreme B&W + selective colour',
      'Halftone dots & manga screentones',
      'Gekiga dramatic realism',
      'Webtoon vertical scroll pacing',
      'Sound-assisted & guided digital flow'
    ]
  }
];
