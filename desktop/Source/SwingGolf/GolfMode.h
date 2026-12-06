#pragma once
#include "CoreMinimal.h"
#include "GameFramework/GameModeBase.h"
#include "GolfMode.generated.h"

class ACameraActor;
class UInstancedStaticMeshComponent;
class IWebSocket;
class SWebBrowser;
class FJsonObject;
class UMaterialInstanceDynamic;

UCLASS()
class AGolfMode : public AGameModeBase
{
    GENERATED_BODY()
public:
    AGolfMode();
    virtual void StartPlay() override;
    virtual void Tick(float DeltaSeconds) override;
    virtual void EndPlay(const EEndPlayReason::Type Reason) override;

private:
    void Connect();
    void Receive(const FString& Message);
    void LoadHole(int32 Hole);
    void RefreshTrees();
    void ApplyDetail(const TSharedPtr<FJsonObject>& Frame);
    void DrawFrame(float DeltaSeconds);
    UStaticMesh* Asset(const FString& Name);
    UStaticMeshComponent* Piece(UStaticMesh* Mesh);
    FVector Point(const TSharedPtr<FJsonObject>& P) const;
    FQuat Rotation(const TArray<TSharedPtr<class FJsonValue>>& Q) const;
    TSharedPtr<IWebSocket> Socket;
    TSharedPtr<SWebBrowser> Overlay;
    TSharedPtr<FJsonObject> Previous, Latest, Layout, AssetPaths;
    double Arrival = 0, RetryAfter = 0;
    bool bConnecting = false;
    int32 Received = 0;
    TArray<float> ShotTimes;
    int32 ShotsTaken = 0;
    FVector RightAxis, ForwardAxis, LastForestEye = FVector(1.e9);
    int32 CurrentHole = 0, Foliage = -1, Shadows = -1, Reflections = -1, Scale = -1, LastTrail = -1;
    bool bPutter = false;
    int32 AutoStep = 0;
    int32 TimedFrames = 0;
    float TimedSeconds = 0;
    TArray<FVector> Trail;
    UPROPERTY() TObjectPtr<ACameraActor> Camera;
    UPROPERTY() TObjectPtr<UStaticMeshComponent> Terrain;
    UPROPERTY() TArray<TObjectPtr<UStaticMeshComponent>> Balls;
    UPROPERTY() TArray<TObjectPtr<UMaterialInstanceDynamic>> BallLooks;
    UPROPERTY() TArray<TObjectPtr<UStaticMeshComponent>> Limbs;
    UPROPERTY() TArray<TObjectPtr<UInstancedStaticMeshComponent>> Forest;
    UPROPERTY() TMap<FString,TObjectPtr<UStaticMesh>> Assets;
};

