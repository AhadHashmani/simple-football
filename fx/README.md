# Visual effects (Effekseer)

Simple Football draws touchdown and field-goal effects with the
[Effekseer](https://effekseer.github.io/) WebGL runtime.

- `effekseer.min.js` and `effekseer.wasm` come from
  [EffekseerForWebGL 1.80.8](https://github.com/effekseer/EffekseerForWebGL)
  (MIT License, Effekseer Project).
- `effects/00_Basic/` holds the official sample effects from
  [Effekseer ResourceData](https://github.com/effekseer/ResourceData)
  (`Simple_Turbulence_Fireworks`, `Simple_Ring_Shape1`, `Laser02`).
- `effects/celebration/` holds `iwai-ume.efkefc` by HATO from the CC0
  [Effekseer sample effects](https://effekseer.github.io/en/contribute.html)
  collection.

The game loads `js/fx.js`. That file watches the score through the game's
`match.step` modifier and plays the effects. It does not change gameplay.
