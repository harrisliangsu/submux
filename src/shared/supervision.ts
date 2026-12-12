import type { SteeringMethod, SubmuxConfig } from "./types.js";

export function steeringAllowed(
  settings: SubmuxConfig["supervision"], method: SteeringMethod | undefined
): method is SteeringMethod {
  return !!method && settings.steering !== "off" &&
    (method !== "interrupt_resume" || settings.allowInterruptResume);
}
