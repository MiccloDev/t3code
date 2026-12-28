import type { AssemblyClearanceReport } from "@t3tools/shared/build3dAnalysis";
import { useGT } from "gt-react";
import {
  EllipsisIcon,
  MessageSquarePlusIcon,
  PauseIcon,
  PlayIcon,
  RotateCcwIcon,
  Volume2Icon,
  VolumeXIcon,
  XIcon,
} from "lucide-react";
import { useState, type RefObject } from "react";
import { Button } from "~/components/ui/button";
import {
  Menu,
  MenuCheckboxItem,
  MenuGroup,
  MenuGroupLabel,
  MenuPopup,
  MenuRadioGroup,
  MenuRadioItem,
  MenuSeparator,
  MenuTrigger,
} from "~/components/ui/menu";
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "~/components/ui/select";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/components/ui/tooltip";
import { cn } from "~/lib/utils";
import { Build3DControlBar, Build3DControlRow } from "./Build3DControlBar";
import type { OverhangSummary, PartStressSummary, StressLoadDirection } from "./build3dGeometry";
import { motionValueOf, springsBack, type Build3DMotionState } from "./build3dMotion";
import type { Build3DTryScene } from "./build3dScenes";
import type { Build3DSpec } from "./build3dSchema";
import type { Build3DAnalysisMode } from "./Build3DViewport";
import type { WallThicknessSummary } from "./build3dWallThickness";

interface Choice {
  readonly value: string;
  readonly label: string;
}

function ChoiceSelect(props: {
  readonly label: string;
  readonly choices: ReadonlyArray<Choice>;
  readonly value: string;
  readonly onChange: (value: string) => void;
}) {
  return (
    <div className="w-36">
      <Select
        value={props.value}
        onValueChange={(value) => {
          if (value !== null) props.onChange(value);
        }}
      >
        <SelectTrigger size="compact" aria-label={props.label}>
          <SelectValue>
            {props.choices.find((choice) => choice.value === props.value)?.label}
          </SelectValue>
        </SelectTrigger>
        <SelectPopup alignItemWithTrigger={false} side="top">
          {props.choices.map((choice) => (
            <SelectItem key={choice.value} value={choice.value}>
              {choice.label}
            </SelectItem>
          ))}
        </SelectPopup>
      </Select>
    </div>
  );
}

export interface Build3DTryControlsProps {
  readonly spec: Build3DSpec;
  readonly playing: boolean;
  readonly onPlayingChange: (playing: boolean) => void;
  readonly onRestart: () => void;
  readonly soundEnabled: boolean;
  readonly onSoundEnabledChange: (enabled: boolean) => void;
  readonly onRequestChange: () => void;
  readonly scene: Build3DTryScene;
  readonly onSceneChange: (scene: Build3DTryScene) => void;
  readonly showAllLabels: boolean;
  readonly onShowAllLabelsChange: (show: boolean) => void;
  readonly pathTrace: boolean;
  readonly onTogglePathTrace: () => void;
  readonly movedPartId: string | null;
  readonly motionReadoutRef: RefObject<HTMLSpanElement | null>;
  readonly motionValues: Build3DMotionState["values"];
  readonly onSetMotionValue: (partId: string, value: number) => void;
  readonly onTriggerPartMotion: (partId: string) => void;
  readonly analysisMode: Build3DAnalysisMode;
  readonly onAnalysisModeChange: (mode: Build3DAnalysisMode) => void;
  readonly onInspectUnderside: () => void;
  readonly analysisPartId: string | null;
  readonly onAnalysisPartIdChange: (partId: string | null) => void;
  readonly overhangSummary: OverhangSummary | null;
  readonly thicknessSummary: WallThicknessSummary | null;
  readonly clearanceReport: AssemblyClearanceReport | null;
  readonly stressSummary: PartStressSummary | null;
  readonly stressDirection: StressLoadDirection;
  readonly onStressDirectionChange: (direction: StressLoadDirection) => void;
  readonly stressLoadNewtons: number;
  readonly onStressLoadNewtonsChange: (newtons: number) => void;
}

/** The bar under the model in Try it: play, start over, and a menu for everything else. */
export function Build3DTryControls({ motionReadoutRef, ...props }: Build3DTryControlsProps) {
  const gt = useGT();
  const [showControls, setShowControls] = useState(false);
  const { analysisMode } = props;
  const movingParts = props.spec.parts.filter((part) => part.motion !== undefined);
  const movedPart = movingParts.find((part) => part.id === props.movedPartId);

  const partSelect = (label: string) => (
    <ChoiceSelect
      label={label}
      choices={[
        { value: "", label: gt`All parts` },
        ...props.spec.parts.map((part) => ({ value: part.id, label: part.name })),
      ]}
      value={props.analysisPartId ?? ""}
      onChange={(partId) => props.onAnalysisPartIdChange(partId || null)}
    />
  );

  return (
    <Build3DControlBar>
      {analysisMode !== "none" ? (
        <Build3DControlRow>
          {analysisMode === "overhang" ? (
            <>
              {partSelect(gt`Part to inspect overhangs`)}
              {props.overhangSummary ? (
                <span
                  className={cn(
                    "font-mono",
                    props.overhangSummary.needsSupports ? "text-warning" : "text-success",
                  )}
                >
                  {props.overhangSummary.needsSupports
                    ? gt`>45°: ${{ warn: props.overhangSummary.overhangPercent }}% · >60°: ${{ steep: props.overhangSummary.steepOverhangPercent }}% · Supports recommended`
                    : gt`>45°: ${{ warn: props.overhangSummary.overhangPercent }}% · >60°: ${{ steep: props.overhangSummary.steepOverhangPercent }}% · Self-supporting`}
                </span>
              ) : null}
              <Button size="compact" variant="outline" onClick={props.onInspectUnderside}>
                {gt`Inspect underside`}
              </Button>
            </>
          ) : null}

          {analysisMode === "thickness" ? (
            <>
              {partSelect(gt`Part to inspect wall thickness`)}
              {props.thicknessSummary ? (
                <span
                  className={cn(
                    "font-mono",
                    props.thicknessSummary.passed ? "text-success" : "text-warning",
                  )}
                >
                  {props.thicknessSummary.passed
                    ? gt`Min ${{ min: props.thicknessSummary.minThicknessMm }}mm · Median ${{ med: props.thicknessSummary.medianThicknessMm }}mm · Thin (<1.2mm): ${{ thin: props.thicknessSummary.thinAreaPercent }}% · Printable`
                    : gt`Min ${{ min: props.thicknessSummary.minThicknessMm }}mm · Median ${{ med: props.thicknessSummary.medianThicknessMm }}mm · Thin (<1.2mm): ${{ thin: props.thicknessSummary.thinAreaPercent }}% · Reinforce thin walls`}
                </span>
              ) : null}
            </>
          ) : null}

          {analysisMode === "clearance" && props.clearanceReport ? (
            <span
              className={cn(
                "font-mono",
                props.clearanceReport.passed ? "text-success" : "text-warning",
              )}
            >
              {props.clearanceReport.minGapMm !== null
                ? gt`Min gap ${{ gap: props.clearanceReport.minGapMm }}mm · Interferences: ${{ inter: props.clearanceReport.interferenceCount }} · Fused (<0.14mm): ${{ fused: props.clearanceReport.fusedCount }} · Running fit: ${{ run: props.clearanceReport.runningFitCount }}`
                : gt`No adjacent mating parts within 2.0mm`}
            </span>
          ) : null}

          {analysisMode === "stress" ? (
            <>
              {partSelect(gt`Part to stress test`)}
              <ChoiceSelect
                label={gt`Load direction`}
                choices={[
                  { value: "down", label: gt`Downward load` },
                  { value: "side", label: gt`Side load` },
                  { value: "pull", label: gt`Pull load` },
                  { value: "twist", label: gt`Twist / torque` },
                ]}
                value={props.stressDirection}
                onChange={(direction) =>
                  props.onStressDirectionChange(direction as StressLoadDirection)
                }
              />
              <span className="text-muted-foreground">
                {gt`${{ newtons: props.stressLoadNewtons }}N`}
              </span>
              <input
                type="range"
                min={5}
                max={200}
                step={5}
                value={props.stressLoadNewtons}
                onChange={(event) => props.onStressLoadNewtonsChange(Number(event.target.value))}
                aria-label={gt`Stress test load in Newtons`}
                className="w-24 accent-primary"
              />
              {props.stressSummary ? (
                <span className="font-mono text-warning">
                  {gt`Peak ${{ mpa: props.stressSummary.maxStressMpa }} MPa · Defl ${{ mm: props.stressSummary.maxDeflectionMm }}mm · SF ${{ sf: props.stressSummary.safetyFactor }}x`}
                </span>
              ) : null}
              <span className="text-3xs text-muted-foreground">
                {gt`Early analytical estimate only (single-part, no infill or impact modeling). Physically test any load-bearing part.`}
              </span>
            </>
          ) : null}

          <Button
            size="icon-xs"
            variant="ghost-muted"
            aria-label={gt`Close`}
            onClick={() => props.onAnalysisModeChange("none")}
          >
            <XIcon />
          </Button>
        </Build3DControlRow>
      ) : movedPart ? (
        <div className="px-2 pt-0.5 text-center text-2xs text-muted-foreground">
          {movedPart.motion?.label ?? movedPart.name}{" "}
          <span ref={motionReadoutRef} className="font-medium text-foreground tabular-nums" />
        </div>
      ) : movingParts.length > 0 ? (
        <div className="px-2 pt-0.5 text-center text-2xs text-muted-foreground">
          {gt`Drag hinges, press buttons, or spin wheels directly in 3D`}
        </div>
      ) : null}

      {showControls ? (
        <Build3DControlRow>
          {movingParts.map((part) =>
            part.motion?.type !== "spin" && !springsBack(part) ? (
              <label key={part.id} className="inline-flex items-center gap-1.5 text-foreground">
                <span>{part.motion?.label ?? part.name}</span>
                <input
                  type="range"
                  min={0}
                  max={1}
                  step={0.02}
                  value={motionValueOf(part, props.motionValues)}
                  onChange={(event) => props.onSetMotionValue(part.id, Number(event.target.value))}
                  className="w-20 accent-primary"
                />
              </label>
            ) : (
              <Button
                key={part.id}
                size="compact"
                variant="outline"
                onClick={() => props.onTriggerPartMotion(part.id)}
              >
                {part.motion?.label ?? part.name}
              </Button>
            ),
          )}
        </Build3DControlRow>
      ) : null}

      <div className="flex items-center justify-center gap-0.5">
        {movingParts.length > 0 ? (
          <Button
            size="compact"
            variant="ghost"
            onClick={() => props.onPlayingChange(!props.playing)}
          >
            {props.playing ? <PauseIcon /> : <PlayIcon />}
            {props.playing ? gt`Pause` : gt`Play motion`}
          </Button>
        ) : null}
        <Button size="compact" variant="ghost" onClick={props.onRestart}>
          <RotateCcwIcon />
          {gt({ context: "start a 3D model's movement over" })`Restart`}
        </Button>
        <Tooltip>
          <TooltipTrigger
            render={
              <Button
                size="icon-sm"
                variant="ghost"
                aria-label={gt`Sound`}
                aria-pressed={props.soundEnabled}
                onClick={() => props.onSoundEnabledChange(!props.soundEnabled)}
              />
            }
          >
            {props.soundEnabled ? <Volume2Icon /> : <VolumeXIcon />}
          </TooltipTrigger>
          <TooltipPopup>{gt`Sound`}</TooltipPopup>
        </Tooltip>
        <Menu>
          <Tooltip>
            <TooltipTrigger
              render={
                <MenuTrigger
                  render={<Button size="icon-sm" variant="ghost" aria-label={gt`More`} />}
                />
              }
            >
              <EllipsisIcon />
            </TooltipTrigger>
            <TooltipPopup>{gt`More`}</TooltipPopup>
          </Tooltip>
          <MenuPopup side="top" align="center">
            <MenuGroup>
              <MenuGroupLabel>{gt`Scene`}</MenuGroupLabel>
              <MenuRadioGroup
                value={props.scene}
                onValueChange={(scene) => props.onSceneChange(scene as Build3DTryScene)}
              >
                <MenuRadioItem value="desk" closeOnClick>
                  {gt({ context: "furniture a model stands on" })`Desk`}
                </MenuRadioItem>
                <MenuRadioItem value="studio" closeOnClick>
                  {gt`Studio`}
                </MenuRadioItem>
              </MenuRadioGroup>
            </MenuGroup>
            <MenuSeparator />
            <MenuGroup>
              <MenuGroupLabel>{gt({
                context: "noun, tests run on a 3D model",
              })`Checks`}</MenuGroupLabel>
              <MenuRadioGroup
                value={analysisMode}
                onValueChange={(mode) => props.onAnalysisModeChange(mode as Build3DAnalysisMode)}
              >
                <MenuRadioItem value="none" closeOnClick>
                  {gt({ context: "no check is shown" })`Off`}
                </MenuRadioItem>
                <MenuRadioItem value="overhang" closeOnClick>
                  {gt`Overhangs`}
                </MenuRadioItem>
                <MenuRadioItem value="thickness" closeOnClick>
                  {gt`Thickness`}
                </MenuRadioItem>
                <MenuRadioItem value="clearance" closeOnClick>
                  {gt`Clearance`}
                </MenuRadioItem>
                <MenuRadioItem value="stress" closeOnClick>
                  {gt`Stress test`}
                </MenuRadioItem>
              </MenuRadioGroup>
            </MenuGroup>
            <MenuSeparator />
            {movingParts.length > 0 ? (
              <MenuCheckboxItem checked={showControls} onCheckedChange={setShowControls}>
                {gt`Sliders and buttons`}
              </MenuCheckboxItem>
            ) : null}
            {movingParts.length > 3 ? (
              <MenuCheckboxItem
                checked={props.showAllLabels}
                onCheckedChange={props.onShowAllLabelsChange}
              >
                {gt`All labels`}
              </MenuCheckboxItem>
            ) : null}
            <MenuCheckboxItem checked={props.pathTrace} onCheckedChange={props.onTogglePathTrace}>
              {gt`Photo Render`}
            </MenuCheckboxItem>
          </MenuPopup>
        </Menu>
        <Button size="compact" variant="ghost" onClick={props.onRequestChange}>
          <MessageSquarePlusIcon />
          {gt`Change`}
        </Button>
      </div>
    </Build3DControlBar>
  );
}
