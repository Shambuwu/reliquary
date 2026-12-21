using SpireHost.Driver;

namespace SpireHost.Driver;

/// <summary>
/// Registers Reliquary's one-shot replay bootstrap in the production SpireNet
/// driver. The lifecycle is inert unless a shadow request explicitly arms it.
/// </summary>
internal sealed class ShadowReplayBootstrapModule : IDriverModule
{
    public string Name => "reliquary:shadow-replay";

    public void Register(DriverRegistry registry)
    {
        registry.SetLifecycle(new ShadowReplayBootstrapLifecycle());
    }
}
