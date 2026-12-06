using UnrealBuildTool;
public class SwingGolfTarget : TargetRules
{
    public SwingGolfTarget(TargetInfo Target) : base(Target)
    {
        Type = TargetType.Game;
        DefaultBuildSettings = BuildSettingsVersion.V7;
        IncludeOrderVersion = EngineIncludeOrderVersion.Unreal5_8;
        ExtraModuleNames.Add("SwingGolf");
    }
}

