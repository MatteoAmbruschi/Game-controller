using UnrealBuildTool;

public class SwingGolf : ModuleRules
{
    public SwingGolf(ReadOnlyTargetRules Target) : base(Target)
    {
        PCHUsage = PCHUsageMode.UseExplicitOrSharedPCHs;
        PublicDependencyModuleNames.AddRange(new[] { "Core", "CoreUObject", "Engine" });
        PrivateDependencyModuleNames.AddRange(new[] { "Slate", "SlateCore", "InputCore", "WebSockets", "WebBrowser", "Json", "RHI" });
    }
}

