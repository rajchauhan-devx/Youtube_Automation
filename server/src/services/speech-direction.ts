/** Directions travel as production metadata, never as part of the transcript. */
export interface SpeechContext {
  acting?: string;
  pace?: number;
  title?: string;
  chapter?: string;
  previous?: string;
  next?: string;
}

export function speechDirection(context: SpeechContext = {}, speaker?: string): string {
  const notes = [
    'Speak naturally to one listener. Read the passage for meaning before performing it. Let changes in what the speaker knows or feels shape the phrasing. Keep factual passages clear and understated. Connect related thoughts and use emphasis sparingly. Speak only the supplied transcript.',
    context.acting,
    speaker && `Perform the part of ${speaker.slice(0, 90)}.`,
  ];
  return notes.filter(Boolean).join(' ');
}
