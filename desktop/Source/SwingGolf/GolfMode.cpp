#include "GolfMode.h"
#include "Camera/CameraActor.h"
#include "Camera/CameraComponent.h"
#include "Components/InstancedStaticMeshComponent.h"
#include "Dom/JsonObject.h"
#include "Engine/Engine.h"
#include "Engine/GameViewportClient.h"
#include "Engine/StaticMesh.h"
#include "Materials/MaterialInstanceDynamic.h"
#include "GameFramework/PlayerController.h"
#include "Engine/World.h"
#include "DrawDebugHelpers.h"
#include "IWebSocket.h"
#include "Misc/FileHelper.h"
#include "Misc/Paths.h"
#include "SWebBrowser.h"
#include "Serialization/JsonSerializer.h"
#include "WebSocketsModule.h"
#include "UnrealClient.h"
#include "RHI.h"

DEFINE_LOG_CATEGORY_STATIC(LogGolf, Log, All);

namespace {
FString Port()
{
    const FString Value=FPlatformMisc::GetEnvironmentVariable(TEXT("SWING_HTTP_PORT"));
    return Value.IsEmpty()?TEXT("8080"):Value;
}
TSharedPtr<FJsonObject> Parse(const FString& Text)
{
    TSharedPtr<FJsonObject> Obj;
    FJsonSerializer::Deserialize(TJsonReaderFactory<>::Create(Text), Obj);
    return Obj;
}
}

AGolfMode::AGolfMode()
{
    PrimaryActorTick.bCanEverTick = true;
    DefaultPawnClass = nullptr;
    RootComponent = CreateDefaultSubobject<USceneComponent>(TEXT("CourseRoot"));
}

UStaticMesh* AGolfMode::Asset(const FString& Name)
{
    if (const auto* Cached = Assets.Find(Name)) return Cached->Get();
    if(!AssetPaths || !AssetPaths->HasField(Name)) return nullptr;
    const FString Path = AssetPaths->GetStringField(Name);
    UStaticMesh* Mesh = LoadObject<UStaticMesh>(nullptr,*Path);
    ensureMsgf(Mesh, TEXT("Missing cooked golf mesh: %s"), *Path);
    Assets.Add(Name, Mesh);
    return Mesh;
}

UStaticMeshComponent* AGolfMode::Piece(UStaticMesh* Mesh)
{
    auto* Part = NewObject<UStaticMeshComponent>(this);
    Part->SetupAttachment(RootComponent);
    Part->SetMobility(EComponentMobility::Movable);
    Part->SetCollisionEnabled(ECollisionEnabled::NoCollision);
    Part->SetStaticMesh(Mesh);
    Part->RegisterComponent();
    return Part;
}

void AGolfMode::StartPlay()
{
    Super::StartPlay();
    SetActorHiddenInGame(false);
    FString AssetList;
    FFileHelper::LoadFileToString(AssetList,*(FPaths::ProjectContentDir()/TEXT("CourseData/assets.json")));
    AssetPaths=Parse(AssetList);
    RightAxis = Asset(TEXT("AxisRight")) ? Asset(TEXT("AxisRight"))->GetBounds().Origin.GetSafeNormal() : FVector::RightVector;
    ForwardAxis = Asset(TEXT("AxisForward")) ? Asset(TEXT("AxisForward"))->GetBounds().Origin.GetSafeNormal() : FVector::ForwardVector;
    Camera = GetWorld()->SpawnActor<ACameraActor>();
    Camera->GetCameraComponent()->bConstrainAspectRatio = false;
    auto* PC = GetWorld()->GetFirstPlayerController();
    PC->SetViewTarget(Camera);
    PC->bShowMouseCursor = true;
    Terrain = Piece(nullptr);
    for(int32 I=0; I<3; ++I) Limbs.Add(Piece(Asset(FString::Printf(TEXT("Swing%d"),I))));
    for(auto& Limb:Limbs) Limb->SetVisibility(false);
    UStaticMesh* Sphere = LoadObject<UStaticMesh>(nullptr,TEXT("/Engine/BasicShapes/Sphere.Sphere"));
    UMaterialInterface* BallMaterial = LoadObject<UMaterialInterface>(nullptr,TEXT("/Game/Materials/M_Ball.M_Ball"));
    for(int32 I=0; I<4; ++I) {
        auto* Ball=Piece(Sphere); Ball->SetVisibility(false); Balls.Add(Ball);
        auto* Look=BallMaterial?UMaterialInstanceDynamic::Create(BallMaterial,this):nullptr;
        if(Look) Ball->SetMaterial(0,Look);
        BallLooks.Add(Look);
    }
    for(const TCHAR* Name : {TEXT("Canopy"), TEXT("CanopyVista")})
    {
        auto* F = NewObject<UInstancedStaticMeshComponent>(this);
        F->SetupAttachment(RootComponent);
        F->SetStaticMesh(Asset(Name));
        F->SetCollisionEnabled(ECollisionEnabled::NoCollision);
        F->RegisterComponent();
        Forest.Add(F);
    }
    LoadHole(2);
    // Test hook: SWING_SHOTS="12,20" saves screenshots (with HUD) at those seconds, then quits.
    for(const FString& T : TArray<FString>([&]{TArray<FString> P;FPlatformMisc::GetEnvironmentVariable(TEXT("SWING_SHOTS")).ParseIntoArray(P,TEXT(","));return P;}()))
        ShotTimes.Add(FCString::Atof(*T));
    // Test hook: SWING_NO_OVERLAY=1 runs without the HUD page (isolates browser cost in performance checks).
    if(FPlatformMisc::GetEnvironmentVariable(TEXT("SWING_NO_OVERLAY")).IsEmpty())
    {
        Overlay = SNew(SWebBrowser).InitialURL(FString::Printf(TEXT("http://127.0.0.1:%s/?desktop&native"),*Port()))
            .SupportsTransparency(true).ShowControls(false);
        GEngine->GameViewport->AddViewportWidgetContent(Overlay.ToSharedRef());
        FInputModeGameAndUI Input;
        Input.SetWidgetToFocus(Overlay);
        PC->SetInputMode(Input);
    }
    Connect();
}

void AGolfMode::Connect()
{
    // Retry only after the attempt has failed or closed: a slow first frame must not abort a pending handshake.
    bConnecting = true;
    Socket = FWebSocketsModule::Get().CreateWebSocket(FString::Printf(TEXT("ws://127.0.0.1:%s/display"),*Port()));
    Socket->OnMessage().AddUObject(this,&AGolfMode::Receive);
    Socket->OnConnected().AddWeakLambda(this,[this]{bConnecting=false;UE_LOG(LogGolf,Log,TEXT("Connected to game service"));});
    Socket->OnConnectionError().AddWeakLambda(this,[this](const FString& Error){
        bConnecting=false;RetryAfter=FPlatformTime::Seconds()+1;UE_LOG(LogGolf,Warning,TEXT("Game service connection failed: %s"),*Error);});
    Socket->OnClosed().AddWeakLambda(this,[this](int32 Code,const FString& Reason,bool){
        bConnecting=false;RetryAfter=FPlatformTime::Seconds()+1;UE_LOG(LogGolf,Warning,TEXT("Game service closed: %d %s"),Code,*Reason);});
    Socket->Connect();
}

void AGolfMode::Receive(const FString& Message)
{
    const auto Packet = Parse(Message);
    if(!Packet || !Packet->HasField(TEXT("frame"))) { UE_LOG(LogGolf,Warning,TEXT("Unreadable frame (%d chars)"),Message.Len()); return; }
    if(Received++==0) UE_LOG(LogGolf,Log,TEXT("First frame received"));
    Previous = Latest;
    Latest = Packet->GetObjectField(TEXT("frame"));
    Arrival = FPlatformTime::Seconds();
    if(!Previous || Previous->GetStringField(TEXT("state")) != Latest->GetStringField(TEXT("state")) ||
        Previous->GetNumberField(TEXT("hole")) != Latest->GetNumberField(TEXT("hole"))) Previous = Latest;
}

FVector AGolfMode::Point(const TSharedPtr<FJsonObject>& P) const
{
    return 100*(RightAxis*P->GetNumberField(TEXT("x"))-ForwardAxis*P->GetNumberField(TEXT("z"))+FVector::UpVector*P->GetNumberField(TEXT("y")));
}

FQuat AGolfMode::Rotation(const TArray<TSharedPtr<FJsonValue>>& Q) const
{
    const FVector Axis = -(RightAxis*Q[0]->AsNumber()+FVector::UpVector*Q[1]->AsNumber()-ForwardAxis*Q[2]->AsNumber());
    return FQuat(Axis.X,Axis.Y,Axis.Z,Q[3]->AsNumber()).GetNormalized();
}

void AGolfMode::LoadHole(int32 Hole)
{
    if(Hole==CurrentHole) return;
    CurrentHole=Hole;
    const FString Name=FString::Printf(TEXT("Hole%d"),Hole);
    Terrain->SetStaticMesh(Asset(Name));
    FString Text;
    const FString Path=FPaths::ProjectContentDir()/TEXT("CourseData")/(Name+TEXT(".json"));
    Layout = FFileHelper::LoadFileToString(Text,*Path) ? Parse(Text) : nullptr;
    LastForestEye = FVector(1.e9);
    RefreshTrees();
}

void AGolfMode::RefreshTrees()
{
    if(!Layout || Forest.Num()!=2) return;
    const double Started=FPlatformTime::Seconds();
    ON_SCOPE_EXIT{UE_LOG(LogGolf,Log,TEXT("trees refreshed in %.1f ms (near %d, far %d)"),1000*(FPlatformTime::Seconds()-Started),
        Forest[0]->GetInstanceCount(),Forest[1]->GetInstanceCount());};
    LastForestEye=Camera->GetActorLocation();
    for(auto& F:Forest) F->ClearInstances();
    for(const TCHAR* Set : {TEXT("trees"),TEXT("decor")})
    {
        const auto& Trees=Layout->GetArrayField(Set);
        const int32 Count=FCString::Strcmp(Set,TEXT("decor"))==0 ? Trees.Num()*FMath::Max(0,Foliage)/100 : Trees.Num();
        TArray<FTransform> Transforms[2];
        for(int32 I=0; I<Count; ++I)
        {
            const auto Tree=Trees[I]->AsObject();
            const FVector Base=Point(Tree);
            int32 Lod=FVector::DistSquared2D(Base,LastForestEye)<FMath::Square(Shadows==2?2400.f:1200.f)?0:1;
            const UStaticMesh* Mesh=Forest[Lod]->GetStaticMesh();
            if(!Mesh) continue;
            const FBox Box=Mesh->GetBoundingBox();
            const FVector Size=Box.GetSize().ComponentMax(FVector(.01));
            const double Width=Tree->GetNumberField(TEXT("r"))*200;
            const FVector S(Width/Size.X,Width/Size.Y,Tree->GetNumberField(TEXT("height"))*100/Size.Z);
            const FQuat R(FVector::UpVector,I*2.39996);
            FVector Offset=Box.GetCenter();Offset.Z=Box.Min.Z;
            Transforms[Lod].Add(FTransform(R,Base-R.RotateVector(Offset*S),S));
        }
        for(int32 L=0; L<2; ++L) Forest[L]->AddInstances(Transforms[L],false);
    }
}

void AGolfMode::ApplyDetail(const TSharedPtr<FJsonObject>& Frame)
{
    const auto Detail=Frame->GetObjectField(TEXT("detail"));
    const bool bAuto=Frame->GetStringField(TEXT("pref"))==TEXT("auto");
    if(!bAuto) AutoStep=0;
    // Auto preset: step 1 caps at medium (85%, medium shadows, half foliage), step 2 at low (65%, no shadows).
    const int32 RequestedScale=Detail->GetNumberField(TEXT("resolution"));
    const int32 S=AutoStep==2 ? FMath::Min(65,RequestedScale) : AutoStep==1 ? FMath::Min(85,RequestedScale) : RequestedScale;
    const int32 RequestedShadows=Detail->GetNumberField(TEXT("shadows"));
    const int32 H=AutoStep==2 ? 0 : AutoStep==1 ? FMath::Min(1,RequestedShadows) : RequestedShadows;
    const int32 RequestedFoliage=Detail->GetNumberField(TEXT("foliage"));
    const int32 R=Detail->GetNumberField(TEXT("reflections"));
    const int32 F=AutoStep==2 ? 0 : AutoStep==1 ? FMath::Min(50,RequestedFoliage) : RequestedFoliage;
    auto Set=[this](const TCHAR* Key,int32 Value){GEngine->Exec(GetWorld(), *FString::Printf(TEXT("%s %d"),Key,Value));};
    if(S!=Scale){Scale=S;Set(TEXT("r.ScreenPercentage"),S);}
    if(H!=Shadows){Shadows=H;Set(TEXT("sg.ShadowQuality"),H==2?3:H==1?2:0);LastForestEye=FVector(1.e9);}
    if(R!=Reflections){Reflections=R;Set(TEXT("r.SSR.Quality"),R*2);}
    if(F!=Foliage){Foliage=F;LastForestEye=FVector(1.e9);}
}

void AGolfMode::DrawFrame(float Dt)
{
    const auto& F=Latest;
    LoadHole(F->GetNumberField(TEXT("hole")));
    ApplyDetail(F);
    const double Alpha=FMath::Clamp((FPlatformTime::Seconds()-Arrival)*60.,0.,1.);
    auto InterpPoint=[&](const TCHAR* Key){
        return FMath::Lerp(Point(Previous->GetObjectField(Key)),Point(F->GetObjectField(Key)),Alpha);
    };
    const FVector Eye=InterpPoint(TEXT("eye"));
    // Every 2 s: frame rate, mean and worst frame time, GPU time and the active preset (performance checks).
    static double LastLog=0, Sum=0, Worst=0;
    static int32 Frames=0;
    Sum+=Dt; Worst=FMath::Max<double>(Worst,Dt); Frames++;
    if(FPlatformTime::Seconds()-LastLog>2){
        LastLog=FPlatformTime::Seconds();
        const auto D=F->GetObjectField(TEXT("detail"));
        UE_LOG(LogGolf,Log,TEXT("perf fps=%.1f mean=%.2fms worst=%.2fms gpu=%.2fms pref=%s res=%d shadows=%d refl=%d foliage=%d state=%s eye=%s"),
            Frames/FMath::Max(Sum,1e-6),1000*Sum/FMath::Max(Frames,1),1000*Worst,FPlatformTime::ToMilliseconds(RHIGetGPUFrameCycles(0)),
            *F->GetStringField(TEXT("pref")),Scale,Shadows,Reflections,Foliage,*F->GetStringField(TEXT("state")),*Eye.ToString());
        Sum=Worst=0; Frames=0;
    }
    // Test hook: SWING_CAMERA="x,y,z,lx,ly,lz" (game metres) pins the camera for screenshot checks.
    TArray<FString> Fixed;
    FPlatformMisc::GetEnvironmentVariable(TEXT("SWING_CAMERA")).ParseIntoArray(Fixed,TEXT(","));
    if(Fixed.Num()==6){
        auto Game=[&](int32 I){auto P=MakeShared<FJsonObject>();P->SetNumberField(TEXT("x"),FCString::Atod(*Fixed[I]));
            P->SetNumberField(TEXT("y"),FCString::Atod(*Fixed[I+1]));P->SetNumberField(TEXT("z"),FCString::Atod(*Fixed[I+2]));return Point(P);};
        Camera->SetActorLocationAndRotation(Game(0),(Game(3)-Game(0)).Rotation());
    }
    else Camera->SetActorLocationAndRotation(Eye,(InterpPoint(TEXT("look"))-Eye).Rotation());
    FVector2D View(1920,1080); GEngine->GameViewport->GetViewportSize(View);
    Camera->GetCameraComponent()->SetFieldOfView(FMath::RadiansToDegrees(2*FMath::Atan(FMath::Tan(FMath::DegreesToRadians(27.5))*View.X/FMath::Max(1.,View.Y))));
    if(FVector::DistSquared2D(Eye,LastForestEye)>FMath::Square(2500.)) RefreshTrees();
    const auto G=F->GetObjectField(TEXT("golfer"));
    if(bPutter!=G->GetBoolField(TEXT("putter"))){
        bPutter=!bPutter;
        for(int32 I=0;I<Limbs.Num();++I) Limbs[I]->SetStaticMesh(Asset(FString::Printf(TEXT("%s%d"),bPutter?TEXT("Putt"):TEXT("Swing"),I)));
    }
    const auto& Parts=F->GetArrayField(TEXT("parts"));
    for(int32 I=0;I<Limbs.Num();++I){
        Limbs[I]->SetVisibility(G->GetBoolField(TEXT("visible")));
        const auto P=Parts[I]->AsObject();
        Limbs[I]->SetWorldLocationAndRotation(Point(P->GetObjectField(TEXT("position"))),Rotation(P->GetArrayField(TEXT("rotation"))));
    }
    const auto& Positions=F->GetArrayField(TEXT("balls"));
    const auto& Prior=Previous->GetArrayField(TEXT("balls"));
    for(int32 I=0;I<Balls.Num();++I){
        const auto B=Positions.IsValidIndex(I)?Positions[I]->AsObject():nullptr;
        const TSharedPtr<FJsonObject>* Pos=nullptr;
        const bool Show=B && B->TryGetObjectField(TEXT("point"),Pos);
        Balls[I]->SetVisibility(Show);
        if(Show){
            FVector P=Point(*Pos);
            const TSharedPtr<FJsonObject>* Last=nullptr;
            if(Prior.IsValidIndex(I) && Prior[I]->AsObject()->TryGetObjectField(TEXT("point"),Last)) P=FMath::Lerp(Point(*Last),P,Alpha);
            // Drawn about twice the real size up close and growing with distance, so it stays visible in flight;
            // lifted so the larger sphere still rests on the ground instead of sinking into it.
            const double Radius=FMath::Max(4.5,FVector::Distance(P,Eye)*.0045);
            P.Z+=Radius-2.135;
            Balls[I]->SetWorldLocation(P);
            Balls[I]->SetWorldScale3D(FVector(Radius/50));
            const bool bMulti=B->GetBoolField(TEXT("marker"));
            const FColor Player=FColor::FromHex(FString::Printf(TEXT("%06x"),(int32)B->GetNumberField(TEXT("color"))));
            // Multiplayer: each ball takes its player's colour (as on the HUD); alone it stays white.
            if(BallLooks.IsValidIndex(I) && BallLooks[I])
                BallLooks[I]->SetVectorParameterValue(TEXT("Color"),bMulti?FMath::Lerp(FLinearColor::White,FLinearColor(Player),.85f):FLinearColor::White);
            if(bMulti) DrawDebugPoint(GetWorld(),P+FVector(0,0,Radius+40),14,Player,false,0);
        }
    }
    for(const auto& P:F->GetArrayField(TEXT("aim"))) DrawDebugPoint(GetWorld(),Point(P->AsObject()),3,FColor::White,false,0);
    const int32 Id=F->GetNumberField(TEXT("trailId"));
    if(Id!=LastTrail){LastTrail=Id;Trail.Reset();}
    const int32 Active=F->GetNumberField(TEXT("movingBall"));
    if(F->GetStringField(TEXT("state"))==TEXT("flight") && Balls.IsValidIndex(Active)){
        const FVector P=Balls[Active]->GetComponentLocation();
        if(Trail.Num()<2000 && (Trail.IsEmpty() || FVector::DistSquared(P,Trail.Last())>400)) Trail.Add(P);
    }
    for(int32 I=1;I<Trail.Num();++I) DrawDebugLine(GetWorld(),Trail[I-1],Trail[I],FColor(240,232,193),false,0.f,0,1.3f);
    if(F->GetStringField(TEXT("state"))!=TEXT("title")){
        TimedSeconds+=Dt;TimedFrames++;
        if(TimedSeconds>=3){if(F->GetStringField(TEXT("pref"))==TEXT("auto") && TimedFrames/TimedSeconds<55 && AutoStep<2){AutoStep++;UE_LOG(LogGolf,Log,TEXT("auto preset step %d"),AutoStep);}TimedSeconds=0;TimedFrames=0;}
    }
}

void AGolfMode::Tick(float Dt)
{
    Super::Tick(Dt);
    if(Dt>0.1f && Latest) UE_LOG(LogGolf,Warning,TEXT("hitch %.0f ms state=%s"),1000*Dt,*Latest->GetStringField(TEXT("state")));
    if(Socket && !bConnecting && !Socket->IsConnected() && FPlatformTime::Seconds()>=RetryAfter){
        Socket->OnMessage().RemoveAll(this);Socket->OnConnected().RemoveAll(this);Socket->OnConnectionError().RemoveAll(this);Socket->OnClosed().RemoveAll(this);
        Socket->Close();Connect();
    }
    if(Latest && Previous && Camera) DrawFrame(Dt);
    if(ShotTimes.IsValidIndex(ShotsTaken) && GetWorld()->GetRealTimeSeconds()>=ShotTimes[ShotsTaken]){
        FScreenshotRequest::RequestScreenshot(FPaths::ProjectSavedDir()/FString::Printf(TEXT("Shots/shot%d.png"),ShotsTaken),true,false);
        ShotsTaken++;
    }
    else if(!ShotTimes.IsEmpty() && ShotsTaken==ShotTimes.Num() && GetWorld()->GetRealTimeSeconds()>ShotTimes.Last()+2) FPlatformMisc::RequestExit(false);
}

void AGolfMode::EndPlay(const EEndPlayReason::Type Reason)
{
    if(Socket){Socket->OnMessage().RemoveAll(this);Socket->OnConnected().RemoveAll(this);Socket->OnConnectionError().RemoveAll(this);Socket->OnClosed().RemoveAll(this);Socket->Close();Socket.Reset();}
    if(Overlay && GEngine && GEngine->GameViewport) GEngine->GameViewport->RemoveViewportWidgetContent(Overlay.ToSharedRef());
    Overlay.Reset();
    Super::EndPlay(Reason);
}

