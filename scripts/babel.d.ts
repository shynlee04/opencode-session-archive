declare module "@babel/core" {
  export function transformAsync(
    code: string,
    options?: {
      readonly filename?: string
      readonly babelrc?: boolean
      readonly configFile?: boolean
      readonly presets?: ReadonlyArray<unknown>
    },
  ): Promise<{ readonly code?: string | null } | null>
}

declare module "@babel/preset-typescript" {
  const preset: unknown
  export default preset
}

declare module "babel-preset-solid" {
  const preset: unknown
  export default preset
}
