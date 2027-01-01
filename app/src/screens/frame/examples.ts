// The five things Frame makes, each with a finished example (D338). To change an example, put another picture under the
// same name in `./examples/`: a still one, and a `-moves` one where it moves. `ratio` is the picture's width over its
// height, and the frame takes that shape.
import balloon from "./examples/balloon.webp";
import boat from "./examples/boat.webp";
import boatMoves from "./examples/boat-moves.webp";
import city from "./examples/city.webp";
import cityMoves from "./examples/city-moves.webp";
import mira from "./examples/mira.webp";
import reel from "./examples/reel.webp";
import reelMoves from "./examples/reel-moves.webp";
import tomas from "./examples/tomas.webp";

export type KindId = "still" | "moving" | "reel" | "film" | "series";

export interface Kind {
  readonly id: KindId;
  readonly name: string;
  /** What the example shows, as somebody would ask for it. */
  readonly idea: string;
  readonly ratio: number;
  readonly picture: string;
  /** The same picture, moving. Somebody who asked for less motion sees `picture`. */
  readonly moves?: string;
  /** The frames behind it: a series is several. */
  readonly behind?: readonly string[];
}

export const KINDS: readonly Kind[] = [
  { id: "still", name: "Still", idea: "A striped balloon drifting over pink dunes at sunrise", ratio: 1.5, picture: balloon },
  { id: "moving", name: "Moving", idea: "A paper boat rocking on the sea at sunset", ratio: 1.5, picture: boat, moves: boatMoves },
  { id: "reel", name: "Reel", idea: "A girl waits under the last lamp as snow starts to fall", ratio: 0.5625, picture: reel, moves: reelMoves },
  { id: "film", name: "Film", idea: "The night the last street lamp goes out", ratio: 2.2, picture: city, moves: cityMoves },
  { id: "series", name: "Series", idea: "Mira keeps the last lamp in a dark city, one night per episode", ratio: 0.8, picture: mira, behind: [city, tomas] },
];
