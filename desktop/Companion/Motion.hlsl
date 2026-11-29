// Compile with fxc /T ps_2_0 /E main /Fo Motion.ps Motion.hlsl.
// Each map tile contains forward and backward displacement side by side.
sampler2D currentFrame : register(s0);
sampler2D nextFrame : register(s1);
sampler2D vectors : register(s2);
float progress : register(c0);
float sleepBreath : register(c1);

float2 displacement(float2 uv, float halfOffset) {
    float2 sampleAt = float2(saturate(uv.x) * 0.5 + halfOffset, saturate(uv.y));
    return (tex2D(vectors, sampleAt).rg - 128.0 / 255.0) * 0.4;
}

float4 main(float2 uv : TEXCOORD0) : COLOR {
    // Only the upper silhouette breathes. The sofa and feet remain grounded.
    uv.y += sleepBreath * smoothstep(0.0, 0.34, 0.64 - uv.y);
    // Invert each flow once more at the estimated source point. Blend after
    // moving both contours into place, in WPF's premultiplied alpha space.
    float2 from = uv - progress * displacement(uv, 0);
    float2 to = uv - (1 - progress) * displacement(uv, 0.5);
    from = uv - progress * displacement(from, 0);
    to = uv - (1 - progress) * displacement(to, 0.5);
    return lerp(tex2D(currentFrame, from), tex2D(nextFrame, to), progress);
}
