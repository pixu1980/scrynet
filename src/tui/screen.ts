export interface ScreenRow {
  readonly text: string;
  readonly image: string | null;
  readonly col?: number;
  readonly bar?: string;
  readonly overlay?: boolean;
}
