import { parseBuild3DSpec, type Build3DSpec } from "@t3tools/shared/build3d";
import data from "./sampleCassettePlayer.json";

export const SAMPLE_CASSETTE_PLAYER_SPEC: Build3DSpec =
  parseBuild3DSpec(JSON.stringify(data)) ?? (data as unknown as Build3DSpec);
