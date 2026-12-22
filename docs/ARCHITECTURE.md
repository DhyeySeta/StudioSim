# Architecture

```
index.html -> src/main.tsx -> src/App.tsx -> TanStack Query -> src/api.ts -> localStorage
```

- `src/App.tsx` — dashboard, set-builder canvas, catalog, camera/lens
  dropdowns, lighting simulator, podcast acoustics, shot list / call sheet,
  budget, roles/share, 16-slide presentation, Next Level Studio, nav pages.
- `src/api.ts` — offline data layer (saved sets, reviews, users, share codes,
  catalog) with the same interface as the hosted version.
- `src/theme.css` — editorial design system (warm paper, ink, amber accent).

## Key formulas
- Field of view: `2 * atan(sensorWidth / (2 * focalLength))`
- Lighting: inverse-square law from published lux output
- Echo: Sabine RT60 = `0.161 * roomVolume / totalAbsorption`
- Microphone level: sensitivity + gain + distance/angle attenuation -> dBFS
