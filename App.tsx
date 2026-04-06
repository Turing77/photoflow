import { StatusBar } from "expo-status-bar";
import * as MediaLibrary from "expo-media-library";
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Animated,
  AppState,
  AppStateStatus,
  BackHandler,
  Dimensions,
  FlatList,
  Image,
  Linking,
  Modal,
  PanResponder,
  Platform,
  Pressable,
  SafeAreaView,
  StatusBar as RNStatusBar,
  StyleSheet,
  Text,
  View
} from "react-native";

type Decision = "keep" | "delete";
type PhotoAsset = Pick<MediaLibrary.Asset, "id" | "uri" | "filename" | "mediaType" | "creationTime">;
type HistoryEntry = {
  assetId: string;
  asset: PhotoAsset;
  action: "keep" | "delete" | "favorite";
  previousIndex: number;
  addedPendingDelete: boolean;
  addedFavorite: boolean;
};

const PAGE_SIZE = 120;
const BATCH_SIZE = 20;
const SWIPE_THRESHOLD = 110;
const VERTICAL_SWIPE_THRESHOLD = 120;
const SWIPE_VELOCITY_THRESHOLD = 0.45;
const { width: SCREEN_WIDTH, height: SCREEN_HEIGHT } = Dimensions.get("window");
const CARD_WIDTH = SCREEN_WIDTH - 24;
const CARD_HEIGHT = Math.min(SCREEN_HEIGHT * 0.78, 760);
const TOP_SAFE_SPACING = Platform.OS === "android" ? (RNStatusBar.currentHeight ?? 0) + 8 : 8;

function shuffleAssets<T>(items: T[]) {
  const next = [...items];
  for (let i = next.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1));
    [next[i], next[j]] = [next[j], next[i]];
  }
  return next;
}

function formatAssetTime(timestamp?: number) {
  if (!timestamp) {
    return "Unknown time";
  }

  const date = new Date(timestamp);
  return new Intl.DateTimeFormat("zh-CN", {
    year: "numeric",
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit"
  }).format(date);
}

export default function App() {
  const [permission, setPermission] = useState<MediaLibrary.PermissionResponse | null>(null);
  const [assets, setAssets] = useState<PhotoAsset[]>([]);
  const [assetPool, setAssetPool] = useState<PhotoAsset[]>([]);
  const [poolCursor, setPoolCursor] = useState(0);
  const [index, setIndex] = useState(0);
  const [pendingDeleteIds, setPendingDeleteIds] = useState<string[]>([]);
  const [favoriteIds, setFavoriteIds] = useState<string[]>([]);
  const [history, setHistory] = useState<HistoryEntry[]>([]);
  const [loading, setLoading] = useState(false);
  const [refreshToken, setRefreshToken] = useState(0);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [permissionMessage, setPermissionMessage] = useState<string | null>(null);
  const [deletePreviewVisible, setDeletePreviewVisible] = useState(false);
  const [previewingDeleteAssetId, setPreviewingDeleteAssetId] = useState<string | null>(null);

  const appState = useRef<AppStateStatus>(AppState.currentState);
  const translate = useRef(new Animated.ValueXY()).current;
  const zoomScale = useRef(new Animated.Value(1)).current;
  const zoomTranslate = useRef(new Animated.ValueXY()).current;
  const loadingRef = useRef(false);
  const isPinchingRef = useRef(false);
  const isPanningZoomRef = useRef(false);
  const isTransitioningRef = useRef(false);
  const pinchStartDistanceRef = useRef(0);
  const pinchStartScaleRef = useRef(1);
  const currentScaleRef = useRef(1);
  const zoomPanStartRef = useRef({ x: 0, y: 0 });
  const zoomTouchStartRef = useRef({ x: 0, y: 0 });
  const currentZoomOffsetRef = useRef({ x: 0, y: 0 });

  useEffect(() => {
    loadingRef.current = loading;
  }, [loading]);

  const clampScale = useCallback((value: number) => Math.min(3, Math.max(1, value)), []);

  const resetZoom = useCallback(() => {
    currentScaleRef.current = 1;
    zoomPanStartRef.current = { x: 0, y: 0 };
    currentZoomOffsetRef.current = { x: 0, y: 0 };
    Animated.spring(zoomScale, {
      toValue: 1,
      tension: 45,
      friction: 8,
      useNativeDriver: true
    }).start();
    Animated.spring(zoomTranslate, {
      toValue: { x: 0, y: 0 },
      tension: 45,
      friction: 8,
      useNativeDriver: true
    }).start();
  }, [zoomScale, zoomTranslate]);

  const getTouchDistance = useCallback((touches: readonly { pageX: number; pageY: number }[]) => {
    if (touches.length < 2) {
      return 0;
    }
    const [first, second] = touches;
    const dx = first.pageX - second.pageX;
    const dy = first.pageY - second.pageY;
    return Math.sqrt(dx * dx + dy * dy);
  }, []);

  const clampZoomOffset = useCallback((value: number, axisSize: number, scale: number) => {
    const maxOffset = Math.max(0, ((axisSize * scale) - axisSize) / 2);
    return Math.min(maxOffset, Math.max(-maxOffset, value));
  }, []);
  const requestPermission = useCallback(async () => {
    setPermissionMessage("Requesting media library permission...");
    try {
      const response = await MediaLibrary.requestPermissionsAsync();
      setPermission(response);
      setPermissionMessage(JSON.stringify(response));
      return response;
    } catch (error) {
      const message = error instanceof Error ? error.message : "Permission request failed";
      setPermissionMessage(message);
      throw error;
    }
  }, []);

  useEffect(() => {
    let cancelled = false;

    void (async () => {
      try {
        const response = await MediaLibrary.getPermissionsAsync();
        if (!cancelled) {
          setPermission(response);
          setPermissionMessage(JSON.stringify(response));
        }
      } catch (error) {
        if (!cancelled) {
          setLoadError(error instanceof Error ? error.message : "Permission check failed");
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, []);

  const currentAsset = assets[index];
  const nextAsset = assets[index + 1];
  const pendingDeleteSet = useMemo(() => new Set(pendingDeleteIds), [pendingDeleteIds]);
  const favoriteSet = useMemo(() => new Set(favoriteIds), [favoriteIds]);
  const assetLookup = useMemo(() => {
    const map = new Map<string, PhotoAsset>();
    assetPool.forEach((asset) => map.set(asset.id, asset));
    assets.forEach((asset) => map.set(asset.id, asset));
    return map;
  }, [assetPool, assets]);
  const pendingDeleteAssets = useMemo(
    () =>
      pendingDeleteIds
        .map((id) => assetLookup.get(id))
        .filter((asset): asset is PhotoAsset => Boolean(asset)),
    [assetLookup, pendingDeleteIds]
  );
  const previewingDeleteAsset = useMemo(
    () => pendingDeleteAssets.find((asset) => asset.id === previewingDeleteAssetId) ?? null,
    [pendingDeleteAssets, previewingDeleteAssetId]
  );

  const fillNextBatch = useCallback((pool: PhotoAsset[], start: number, reset = false) => {
    const nextBatch = pool.slice(start, start + BATCH_SIZE);
    setAssets(nextBatch);
    setPoolCursor(start + nextBatch.length);
    setIndex(0);
    if (reset) {
      setHistory([]);
    }
  }, []);

  const loadAssets = useCallback(async () => {
    if (loadingRef.current) {
      return;
    }

    setLoading(true);
    setLoadError(null);
    try {
      let after: string | undefined;
      let hasNextPage = true;
      const collected: PhotoAsset[] = [];

      while (hasNextPage) {
        const page = await MediaLibrary.getAssetsAsync({
          first: PAGE_SIZE,
          mediaType: [MediaLibrary.MediaType.photo],
          after,
          sortBy: [MediaLibrary.SortBy.creationTime]
        });

        collected.push(
          ...page.assets.map((asset) => ({
            id: asset.id,
            uri: asset.uri,
            filename: asset.filename,
            mediaType: asset.mediaType,
            creationTime: asset.creationTime
          }))
        );

        hasNextPage = page.hasNextPage;
        after = page.endCursor ?? undefined;
      }

      const shuffledPool = shuffleAssets(collected);
      setAssetPool(shuffledPool);
      fillNextBatch(shuffledPool, 0, true);
    } catch (error) {
      const message = error instanceof Error ? error.message : "Unknown error";
      setLoadError(message);
    } finally {
      setLoading(false);
    }
  }, [fillNextBatch]);

  useEffect(() => {
    if (permission?.granted) {
      void loadAssets();
    }
  }, [loadAssets, permission?.granted, refreshToken]);

  useEffect(() => {
    if (!permission?.granted || loading || assets.length === 0) {
      return;
    }

    if (index >= assets.length) {
      if (poolCursor >= assetPool.length) {
        const reshuffledPool = shuffleAssets(assetPool);
        setAssetPool(reshuffledPool);
        fillNextBatch(reshuffledPool, 0, true);
        return;
      }

      fillNextBatch(assetPool, poolCursor);
    }
  }, [assetPool, assets.length, fillNextBatch, index, loading, permission?.granted, poolCursor]);

  useEffect(() => {
    const upcomingAssets = assets.slice(index + 1, Math.min(index + 5, assets.length));
    upcomingAssets.forEach((asset) => {
      void Image.prefetch(asset.uri);
    });
  }, [assets, index]);

  const removeMarkedAssets = useCallback(async () => {
    if (pendingDeleteIds.length === 0) {
      return;
    }

    const idsToDelete = [...pendingDeleteIds];
    await MediaLibrary.deleteAssetsAsync(idsToDelete);
    setDeletePreviewVisible(false);
    setAssets([]);
    setAssetPool([]);
    setPoolCursor(0);
    setIndex(0);
    setHistory([]);
    setPendingDeleteIds([]);
    setRefreshToken((value) => value + 1);
  }, [pendingDeleteIds]);

  const undoLastAction = useCallback(() => {
    const lastEntry = history[history.length - 1];
    if (!lastEntry) {
      return;
    }

    setHistory((prev) => prev.slice(0, -1));
    setIndex(lastEntry.previousIndex);
    translate.setValue({ x: 0, y: 0 });

    if (lastEntry.addedPendingDelete) {
      setPendingDeleteIds((prev) => prev.filter((id) => id !== lastEntry.assetId));
    }

    if (lastEntry.addedFavorite) {
      setFavoriteIds((prev) => prev.filter((id) => id !== lastEntry.assetId));
    }
  }, [history, translate]);

  const confirmPendingDeletion = useCallback(() => {
    if (pendingDeleteIds.length === 0) {
      return false;
    }
    setDeletePreviewVisible(true);
    return true;
  }, [pendingDeleteIds.length, removeMarkedAssets]);

  const removeFromPendingDelete = useCallback((assetId: string) => {
    setPendingDeleteIds((prev) => prev.filter((id) => id !== assetId));
    setPreviewingDeleteAssetId((current) => (current === assetId ? null : current));
  }, []);

  useEffect(() => {
    const subscription = AppState.addEventListener("change", (nextState) => {
      const wasActive = appState.current === "active";
      const movingToBackground = nextState === "inactive" || nextState === "background";

      if (wasActive && movingToBackground) {
        confirmPendingDeletion();
      }

      appState.current = nextState;
    });

    return () => {
      subscription.remove();
    };
  }, [confirmPendingDeletion]);

  useEffect(() => {
    if (Platform.OS !== "android") {
      return;
    }

    const backSubscription = BackHandler.addEventListener("hardwareBackPress", () => {
      if (pendingDeleteIds.length > 0) {
        confirmPendingDeletion();
        return true;
      }

      return false;
    });

    return () => {
      backSubscription.remove();
    };
  }, [confirmPendingDeletion, pendingDeleteIds.length]);

  const moveToNext = useCallback((decision: Decision) => {
    if (!currentAsset) {
      isTransitioningRef.current = false;
      return;
    }

    resetZoom();

    const addedPendingDelete = decision === "delete" && !pendingDeleteSet.has(currentAsset.id);

    if (decision === "delete" && !pendingDeleteSet.has(currentAsset.id)) {
      setPendingDeleteIds((prev) => [...prev, currentAsset.id]);
    }

    setHistory((prev) => [
      ...prev,
      {
        assetId: currentAsset.id,
        asset: currentAsset,
        action: decision,
        previousIndex: index,
        addedPendingDelete,
        addedFavorite: false
      }
    ]);
    setIndex((prev) => prev + 1);
    translate.setValue({ x: 0, y: 0 });
    isTransitioningRef.current = false;
  }, [currentAsset, index, pendingDeleteSet, resetZoom, translate]);

  const favoriteAndNext = useCallback(() => {
    if (!currentAsset) {
      return;
    }

    resetZoom();

    const addedFavorite = !favoriteSet.has(currentAsset.id);
    if (addedFavorite) {
      setFavoriteIds((prev) => [...prev, currentAsset.id]);
    }

    setHistory((prev) => [
      ...prev,
      {
        assetId: currentAsset.id,
        asset: currentAsset,
        action: "favorite",
        previousIndex: index,
        addedPendingDelete: false,
        addedFavorite
      }
    ]);
    setIndex((prev) => prev + 1);
    translate.setValue({ x: 0, y: 0 });
  }, [currentAsset, favoriteSet, index, resetZoom, translate]);

  const animateDecision = useCallback((decision: Decision) => {
    if (isTransitioningRef.current) {
      return;
    }

    isTransitioningRef.current = true;
    Animated.timing(translate, {
      toValue: {
        x: decision === "delete" ? SCREEN_WIDTH : -SCREEN_WIDTH,
        y: 0
      },
      duration: 140,
      useNativeDriver: true
    }).start(() => moveToNext(decision));
  }, [moveToNext, translate]);

  const panResponder = useMemo(() => PanResponder.create({
    onMoveShouldSetPanResponder: (_, gesture) =>
      !isPinchingRef.current &&
      !isPanningZoomRef.current &&
      !isTransitioningRef.current &&
      currentScaleRef.current <= 1.02 &&
      (Math.abs(gesture.dx) > 8 || Math.abs(gesture.vx) > SWIPE_VELOCITY_THRESHOLD),
    onPanResponderGrant: () => {
      translate.stopAnimation();
    },
    onPanResponderTerminationRequest: () => false,
    onPanResponderMove: (_, gesture) => {
      translate.setValue({
        x: gesture.dx,
        y: gesture.dy * 0.18
      });
    },
    onPanResponderRelease: (_, gesture) => {
      const isVerticalFavorite =
        gesture.dy > VERTICAL_SWIPE_THRESHOLD &&
        Math.abs(gesture.dy) > Math.abs(gesture.dx) * 1.15;
      const isHorizontalDelete =
        gesture.dx > SWIPE_THRESHOLD ||
        (gesture.vx > SWIPE_VELOCITY_THRESHOLD && gesture.dx > 30);
      const isHorizontalKeep =
        gesture.dx < -SWIPE_THRESHOLD ||
        (gesture.vx < -SWIPE_VELOCITY_THRESHOLD && gesture.dx < -30);

      if (isVerticalFavorite) {
        if (isTransitioningRef.current) {
          return;
        }
        isTransitioningRef.current = true;
        Animated.timing(translate, {
          toValue: { x: 0, y: SCREEN_HEIGHT },
          duration: 180,
          useNativeDriver: true
        }).start(() => favoriteAndNext());
        return;
      }

      if (isHorizontalKeep) {
        animateDecision("keep");
        return;
      }

      if (isHorizontalDelete) {
        animateDecision("delete");
        return;
      }

      Animated.spring(translate, {
        toValue: { x: 0, y: 0 },
        useNativeDriver: true
      }).start();
    },
    onPanResponderTerminate: () => {
      Animated.spring(translate, {
        toValue: { x: 0, y: 0 },
        useNativeDriver: true
      }).start();
    }
  }), [animateDecision, favoriteAndNext, translate]);

  if (!permission) {
    return (
      <SafeAreaView style={styles.permissionScreen}>
        <StatusBar style="dark" />
        <Text style={styles.title}>Photo Flow</Text>
        <Text style={styles.subtitle}>Tap below to explicitly request Android photo permission.</Text>
        <Pressable style={styles.primaryButton} onPress={() => void requestPermission()}>
          <Text style={styles.primaryButtonText}>Request photo access</Text>
        </Pressable>
        <Pressable style={styles.secondaryCta} onPress={() => void Linking.openSettings()}>
          <Text style={styles.secondaryCtaText}>Open system settings</Text>
        </Pressable>
        {permissionMessage ? (
          <Text style={styles.permissionHint}>{permissionMessage}</Text>
        ) : null}
      </SafeAreaView>
    );
  }

  if (!permission.granted) {
    return (
      <SafeAreaView style={styles.permissionScreen}>
        <StatusBar style="dark" />
        <Text style={styles.title}>Photo Flow</Text>
        <Text style={styles.subtitle}>
          Grant photo library access to review local images as a swipeable feed.
        </Text>
        <Pressable style={styles.primaryButton} onPress={() => void requestPermission()}>
          <Text style={styles.primaryButtonText}>Grant access</Text>
        </Pressable>
        <Pressable style={styles.secondaryCta} onPress={() => void Linking.openSettings()}>
          <Text style={styles.secondaryCtaText}>Open system settings</Text>
        </Pressable>
        {permissionMessage ? (
          <Text style={styles.permissionHint}>{permissionMessage}</Text>
        ) : null}
      </SafeAreaView>
    );
  }

  if (loadError) {
    return (
      <SafeAreaView style={styles.permissionScreen}>
        <StatusBar style="dark" />
        <Text style={styles.title}>Photo Flow</Text>
        <Text style={styles.subtitle}>Failed to load photos: {loadError}</Text>
        <Pressable style={styles.primaryButton} onPress={() => void loadAssets()}>
          <Text style={styles.primaryButtonText}>Retry</Text>
        </Pressable>
      </SafeAreaView>
    );
  }

  return (
    <SafeAreaView style={styles.container}>
      <StatusBar style="light" />
      <Modal
        visible={deletePreviewVisible}
        animationType="slide"
        transparent
        onRequestClose={() => setDeletePreviewVisible(false)}
      >
        <View style={styles.modalBackdrop}>
          <View style={styles.modalSheet}>
            <View style={styles.modalHeader}>
              <View>
                <Text style={styles.modalTitle}>Pending delete</Text>
                <Text style={styles.modalSubtitle}>
                  Review {pendingDeleteAssets.length} photo(s) before final delete.
                </Text>
              </View>
              <Pressable onPress={() => setDeletePreviewVisible(false)} style={styles.modalCloseButton}>
                <Text style={styles.modalCloseText}>Close</Text>
              </Pressable>
            </View>

            <FlatList
              data={pendingDeleteAssets}
              keyExtractor={(item) => item.id}
              numColumns={3}
              contentContainerStyle={styles.previewGrid}
              columnWrapperStyle={styles.previewGridRow}
              renderItem={({ item }) => (
                <View style={styles.previewCard}>
                  <Pressable onPress={() => setPreviewingDeleteAssetId(item.id)}>
                    <Image source={{ uri: item.uri }} style={styles.previewImage} resizeMode="cover" />
                  </Pressable>
                  <View style={styles.previewFooter}>
                    <Text style={styles.previewTime} numberOfLines={1}>
                      {formatAssetTime(item.creationTime)}
                    </Text>
                    <Pressable
                      style={styles.previewKeepButton}
                      onPress={() => removeFromPendingDelete(item.id)}
                    >
                      <Text style={styles.previewKeepText}>Keep</Text>
                    </Pressable>
                  </View>
                </View>
              )}
            />

            <View style={styles.modalActions}>
              <Pressable style={styles.modalSecondaryAction} onPress={() => setDeletePreviewVisible(false)}>
                <Text style={styles.modalSecondaryText}>Keep pending</Text>
              </Pressable>
              <Pressable
                style={[styles.modalPrimaryAction, pendingDeleteAssets.length === 0 && styles.modalPrimaryActionDisabled]}
                disabled={pendingDeleteAssets.length === 0}
                onPress={() => void removeMarkedAssets()}
              >
                <Text style={styles.modalPrimaryText}>Delete now</Text>
              </Pressable>
            </View>
          </View>
        </View>
      </Modal>
      <Modal
        visible={Boolean(previewingDeleteAsset)}
        transparent
        animationType="fade"
        onRequestClose={() => setPreviewingDeleteAssetId(null)}
      >
        <View style={styles.lightboxBackdrop}>
          <View style={styles.lightboxHeader}>
            <Text style={styles.lightboxTime}>
              {previewingDeleteAsset ? formatAssetTime(previewingDeleteAsset.creationTime) : ""}
            </Text>
            <Pressable onPress={() => setPreviewingDeleteAssetId(null)} style={styles.lightboxCloseButton}>
              <Text style={styles.lightboxCloseText}>Close</Text>
            </Pressable>
          </View>
          {previewingDeleteAsset ? (
            <Image source={{ uri: previewingDeleteAsset.uri }} style={styles.lightboxImage} resizeMode="contain" />
          ) : null}
          {previewingDeleteAsset ? (
            <View style={styles.lightboxActions}>
              <Pressable
                style={styles.lightboxKeepButton}
                onPress={() => removeFromPendingDelete(previewingDeleteAsset.id)}
              >
                <Text style={styles.lightboxKeepText}>Keep this photo</Text>
              </Pressable>
            </View>
          ) : null}
        </View>
      </Modal>
      <View style={styles.topInset} />

      {permission?.accessPrivileges === "limited" ? (
        <View style={styles.limitedBanner}>
          <Text style={styles.limitedBannerText}>
            System access is limited. Only selected photos are visible right now.
          </Text>
          <Pressable onPress={() => void Linking.openSettings()}>
            <Text style={styles.limitedBannerLink}>Open settings</Text>
          </Pressable>
        </View>
      ) : null}

      <View style={styles.deck}>
        {nextAsset ? (
          <View style={[styles.card, styles.nextCard]}>
            <Image source={{ uri: nextAsset.uri }} style={styles.photoBackground} resizeMode="cover" blurRadius={16} />
            <Image source={{ uri: nextAsset.uri }} style={styles.photo} resizeMode="contain" />
          </View>
        ) : null}

        {currentAsset ? (
          <Animated.View
            style={[
              styles.card,
              styles.currentCard,
              {
                transform: [
                  { translateX: translate.x },
                  { translateY: translate.y },
                  {
                    rotate: translate.x.interpolate({
                      inputRange: [-SCREEN_WIDTH, 0, SCREEN_WIDTH],
                      outputRange: ["-10deg", "0deg", "10deg"]
                    })
                  }
                ]
              }
            ]}
            {...panResponder.panHandlers}
          >
            <Image
              source={{ uri: currentAsset.uri }}
              style={styles.photoBackground}
              resizeMode="cover"
              blurRadius={18}
            />
            <View
              style={styles.zoomLayer}
              onStartShouldSetResponder={(event) => event.nativeEvent.touches.length >= 2}
              onMoveShouldSetResponder={(event) => {
                const touches = event.nativeEvent.touches.length;
                return touches >= 2 || currentScaleRef.current > 1.02;
              }}
              onResponderGrant={(event) => {
                if (event.nativeEvent.touches.length >= 2) {
                  isPinchingRef.current = true;
                  isPanningZoomRef.current = false;
                  pinchStartDistanceRef.current = getTouchDistance(event.nativeEvent.touches);
                  pinchStartScaleRef.current = currentScaleRef.current;
                  return;
                }

                if (currentScaleRef.current > 1.02) {
                  isPanningZoomRef.current = true;
                  zoomPanStartRef.current = {
                    x: currentZoomOffsetRef.current.x,
                    y: currentZoomOffsetRef.current.y
                  };
                  zoomTouchStartRef.current = {
                    x: event.nativeEvent.pageX,
                    y: event.nativeEvent.pageY
                  };
                }
              }}
              onResponderMove={(event) => {
                if (event.nativeEvent.touches.length >= 2) {
                  isPinchingRef.current = true;
                  isPanningZoomRef.current = false;
                  const nextDistance = getTouchDistance(event.nativeEvent.touches);
                  if (pinchStartDistanceRef.current > 0) {
                    const nextScale = clampScale(
                      pinchStartScaleRef.current * (nextDistance / pinchStartDistanceRef.current)
                    );
                    currentScaleRef.current = nextScale;
                    zoomScale.setValue(nextScale);
                  }
                  return;
                }

                if (isPanningZoomRef.current && currentScaleRef.current > 1.02) {
                  const rawX =
                    zoomPanStartRef.current.x + event.nativeEvent.pageX - zoomTouchStartRef.current.x;
                  const rawY =
                    zoomPanStartRef.current.y + event.nativeEvent.pageY - zoomTouchStartRef.current.y;

                  zoomTranslate.setValue({
                    x: clampZoomOffset(rawX, CARD_WIDTH, currentScaleRef.current),
                    y: clampZoomOffset(rawY, CARD_HEIGHT, currentScaleRef.current)
                  });
                  currentZoomOffsetRef.current = {
                    x: clampZoomOffset(rawX, CARD_WIDTH, currentScaleRef.current),
                    y: clampZoomOffset(rawY, CARD_HEIGHT, currentScaleRef.current)
                  };
                }
              }}
              onResponderRelease={() => {
                isPinchingRef.current = false;
                isPanningZoomRef.current = false;
                if (currentScaleRef.current < 1.05) {
                  resetZoom();
                }
              }}
              onResponderTerminate={() => {
                isPinchingRef.current = false;
                isPanningZoomRef.current = false;
                if (currentScaleRef.current < 1.05) {
                  resetZoom();
                }
              }}
            >
              <Animated.Image
                source={{ uri: currentAsset.uri }}
                style={[
                  styles.photo,
                  {
                    transform: [
                      { translateX: zoomTranslate.x },
                      { translateY: zoomTranslate.y },
                      { scale: zoomScale }
                    ]
                  }
                ]}
                resizeMode="contain"
              />
            </View>

            <View style={styles.overlayTop}>
              <SwipeBadge
                text="KEEP"
                color="#8ad7a4"
                align="left"
                opacity={translate.x.interpolate({
                  inputRange: [-180, -40, 0],
                  outputRange: [1, 0.2, 0],
                  extrapolate: "clamp"
                })}
              />
              <SwipeBadge
                text="DELETE"
                color="#ff8c7a"
                align="right"
                opacity={translate.x.interpolate({
                  inputRange: [0, 40, 180],
                  outputRange: [0, 0.2, 1],
                  extrapolate: "clamp"
                })}
              />
            </View>
            <View style={styles.overlayBottom}>
              <SwipeBadge
                text="FAVORITE"
                color="#ffd36d"
                align="center"
                opacity={translate.y.interpolate({
                  inputRange: [0, 40, 180],
                  outputRange: [0, 0.2, 1],
                  extrapolate: "clamp"
                })}
              />
            </View>

            <View style={styles.cardFooter}>
              <View style={styles.cardFooterRow}>
                <Text style={styles.filename} numberOfLines={1}>
                  {formatAssetTime(currentAsset.creationTime)}
                </Text>
                <View style={styles.cardFooterMeta}>
                  {favoriteSet.has(currentAsset.id) ? (
                    <Text style={styles.favoriteBadge}>★</Text>
                  ) : null}
                  <Text style={styles.counterText}>{index + 1}</Text>
                </View>
              </View>
            </View>
          </Animated.View>
        ) : (
          <View style={[styles.card, styles.emptyCard]}>
            <Text style={styles.emptyTitle}>Feed complete</Text>
            <Text style={styles.emptyText}>
              {pendingDeleteIds.length > 0
                ? `${pendingDeleteIds.length} photo(s) are waiting for delete confirmation.`
                : "No more photos are loaded right now."}
            </Text>
            <Pressable style={styles.primaryButton} onPress={confirmPendingDeletion}>
              <Text style={styles.primaryButtonText}>Handle pending deletes</Text>
            </Pressable>
          </View>
        )}
      </View>

      <View style={styles.footerActions}>
        <ActionButton
          label="Undo"
          description="Back"
          tone="neutral"
          disabled={history.length === 0}
          onPress={undoLastAction}
        />
        <ActionButton label="Keep" description="Left" tone="keep" onPress={() => animateDecision("keep")} />
        <ActionButton label="Favorite" description="Star" tone="favorite" onPress={favoriteAndNext} />
        <ActionButton label="Delete" description="Right" tone="delete" onPress={() => animateDecision("delete")} />
      </View>
    </SafeAreaView>
  );
}

function SwipeBadge({
  text,
  color,
  align,
  opacity
}: {
  text: string;
  color: string;
  align: "left" | "right" | "center";
  opacity: Animated.AnimatedInterpolation<string | number>;
}) {
  return (
    <Animated.View
      style={[
        styles.badge,
        align === "right" ? styles.badgeRight : align === "center" ? styles.badgeCenter : styles.badgeLeft,
        { borderColor: color, opacity }
      ]}
    >
      <Text style={[styles.badgeText, { color }]}>{text}</Text>
    </Animated.View>
  );
}

function ActionButton({
  label,
  description,
  tone,
  disabled = false,
  onPress
}: {
  label: string;
  description: string;
  tone: "neutral" | "keep" | "favorite" | "delete";
  disabled?: boolean;
  onPress: () => void;
}) {
  const glyphMap = {
    neutral: "↺",
    keep: "✓",
    favorite: "★",
    delete: "✕"
  } as const;

  return (
    <Pressable
      style={[
        styles.actionButton,
        tone === "delete" && styles.actionButtonDanger,
        tone === "favorite" && styles.actionButtonFavorite,
        tone === "neutral" && styles.actionButtonNeutral,
        disabled && styles.actionButtonDisabled
      ]}
      disabled={disabled}
      onPress={onPress}
    >
      <Text
        style={[
          styles.actionGlyph,
          tone === "delete" && styles.actionGlyphDanger,
          tone === "favorite" && styles.actionGlyphFavorite,
          tone === "neutral" && styles.actionGlyphNeutral,
          disabled && styles.actionGlyphDisabled
        ]}
      >
        {glyphMap[tone]}
      </Text>
      <Text style={[styles.actionDescription, disabled && styles.actionDescriptionDisabled]}>{label}</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: "#101418",
    paddingHorizontal: 12,
    paddingTop: 0,
    paddingBottom: 16
  },
  permissionScreen: {
    flex: 1,
    backgroundColor: "#f5efe6",
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 24
  },
  title: {
    fontSize: 36,
    fontWeight: "800",
    color: "#1e241f",
    marginBottom: 12
  },
  subtitle: {
    fontSize: 16,
    color: "#475449",
    textAlign: "center",
    marginBottom: 24,
    lineHeight: 24
  },
  topInset: {
    height: TOP_SAFE_SPACING
  },
  deck: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    paddingBottom: 8
  },
  card: {
    width: CARD_WIDTH,
    height: CARD_HEIGHT,
    borderRadius: 34,
    overflow: "hidden",
    backgroundColor: "#1a2430"
  },
  currentCard: {
    position: "absolute",
    shadowColor: "#000",
    shadowOffset: { width: 0, height: 18 },
    shadowOpacity: 0.35,
    shadowRadius: 22,
    elevation: 12
  },
  nextCard: {
    transform: [{ scale: 0.97 }, { translateY: 10 }],
    opacity: 0.4
  },
  photo: {
    position: "absolute",
    inset: 0,
    width: "100%",
    height: "100%"
  },
  zoomLayer: {
    position: "absolute",
    inset: 0
  },
  photoBackground: {
    position: "absolute",
    inset: 0,
    width: "100%",
    height: "100%"
  },
  overlayTop: {
    position: "absolute",
    top: 22,
    left: 20,
    right: 20,
    flexDirection: "row",
    justifyContent: "space-between"
  },
  overlayBottom: {
    position: "absolute",
    left: 20,
    right: 20,
    bottom: 116,
    alignItems: "center"
  },
  badge: {
    borderWidth: 3,
    borderRadius: 14,
    paddingHorizontal: 14,
    paddingVertical: 8,
    backgroundColor: "rgba(16,20,24,0.45)"
  },
  badgeLeft: {
    alignSelf: "flex-start"
  },
  badgeRight: {
    alignSelf: "flex-end"
  },
  badgeCenter: {
    alignSelf: "center"
  },
  badgeText: {
    fontSize: 18,
    fontWeight: "900"
  },
  cardFooter: {
    position: "absolute",
    left: 0,
    right: 0,
    bottom: 0,
    paddingHorizontal: 20,
    paddingTop: 30,
    paddingBottom: 18,
    backgroundColor: "rgba(8,11,14,0.44)"
  },
  cardFooterRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 12
  },
  cardFooterMeta: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8
  },
  filename: {
    color: "#ffffff",
    flex: 1,
    fontSize: 19,
    fontWeight: "800",
    marginBottom: 0
  },
  counterText: {
    color: "#dbe4ec",
    fontSize: 18,
    fontWeight: "700"
  },
  favoriteBadge: {
    color: "#ffd36d",
    fontSize: 18,
    fontWeight: "800"
  },
  emptyCard: {
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 28
  },
  emptyTitle: {
    color: "#f4f7fb",
    fontSize: 28,
    fontWeight: "800",
    marginBottom: 10
  },
  emptyText: {
    color: "#b2c0ce",
    fontSize: 16,
    textAlign: "center",
    lineHeight: 24,
    marginBottom: 24
  },
  footerActions: {
    flexDirection: "row",
    justifyContent: "center",
    gap: 12,
    marginTop: 8,
    paddingHorizontal: 8
  },
  actionButton: {
    width: 72,
    height: 72,
    backgroundColor: "#1a232d",
    borderRadius: 999,
    alignItems: "center",
    justifyContent: "center",
    borderWidth: 1,
    borderColor: "#273442"
  },
  actionButtonDanger: {
    backgroundColor: "#2b1f22",
    borderColor: "#6b373d"
  },
  actionButtonFavorite: {
    backgroundColor: "#2b2719",
    borderColor: "#7b6230"
  },
  actionButtonNeutral: {
    backgroundColor: "#1b2027",
    borderColor: "#3b4756"
  },
  actionButtonDisabled: {
    opacity: 0.45
  },
  actionGlyph: {
    color: "#9be2b1",
    fontSize: 24,
    fontWeight: "800",
    marginBottom: 2
  },
  actionGlyphDanger: {
    color: "#ff9a90"
  },
  actionGlyphFavorite: {
    color: "#ffd36d"
  },
  actionGlyphNeutral: {
    color: "#c3ced8"
  },
  actionGlyphDisabled: {
    color: "#7e8b98"
  },
  actionDescription: {
    color: "#d7e0e8",
    fontSize: 11,
    fontWeight: "700"
  },
  actionDescriptionDisabled: {
    color: "#8894a0"
  },
  primaryButton: {
    backgroundColor: "#214f3e",
    paddingHorizontal: 22,
    paddingVertical: 14,
    borderRadius: 18
  },
  primaryButtonText: {
    color: "#f6fff9",
    fontSize: 16,
    fontWeight: "800"
  },
  secondaryCta: {
    marginTop: 14,
    paddingHorizontal: 18,
    paddingVertical: 12
  },
  secondaryCtaText: {
    color: "#214f3e",
    fontSize: 15,
    fontWeight: "700"
  },
  permissionHint: {
    marginTop: 14,
    color: "#475449",
    fontSize: 14,
    textAlign: "center"
  },
  modalBackdrop: {
    flex: 1,
    backgroundColor: "rgba(9,12,16,0.7)",
    justifyContent: "flex-end"
  },
  modalSheet: {
    maxHeight: SCREEN_HEIGHT * 0.78,
    backgroundColor: "#10161d",
    borderTopLeftRadius: 28,
    borderTopRightRadius: 28,
    paddingTop: 18,
    paddingHorizontal: 16,
    paddingBottom: 24
  },
  modalHeader: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "flex-start",
    marginBottom: 14,
    gap: 12
  },
  modalTitle: {
    color: "#f4f7fb",
    fontSize: 22,
    fontWeight: "800",
    marginBottom: 4
  },
  modalSubtitle: {
    color: "#9eb0c1",
    fontSize: 13
  },
  modalCloseButton: {
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderRadius: 999,
    backgroundColor: "#1f2933"
  },
  modalCloseText: {
    color: "#dbe5ee",
    fontSize: 13,
    fontWeight: "700"
  },
  previewGrid: {
    gap: 10,
    paddingBottom: 16
  },
  previewGridRow: {
    gap: 10,
    marginBottom: 10
  },
  previewCard: {
    width: (SCREEN_WIDTH - 52) / 3,
    backgroundColor: "#18212b",
    borderRadius: 18,
    overflow: "hidden"
  },
  previewImage: {
    width: "100%",
    aspectRatio: 1
  },
  previewFooter: {
    paddingHorizontal: 10,
    paddingVertical: 10
  },
  previewTime: {
    color: "#dbe5ee",
    fontSize: 11,
    marginBottom: 8
  },
  previewKeepButton: {
    backgroundColor: "#214f3e",
    borderRadius: 999,
    paddingVertical: 7,
    alignItems: "center"
  },
  previewKeepText: {
    color: "#f6fff9",
    fontSize: 12,
    fontWeight: "800"
  },
  modalActions: {
    flexDirection: "row",
    gap: 10,
    marginTop: 6
  },
  modalSecondaryAction: {
    flex: 1,
    backgroundColor: "#1a232d",
    borderRadius: 16,
    paddingVertical: 14,
    alignItems: "center"
  },
  modalSecondaryText: {
    color: "#d5e0ea",
    fontSize: 14,
    fontWeight: "700"
  },
  modalPrimaryAction: {
    flex: 1,
    backgroundColor: "#8b2f34",
    borderRadius: 16,
    paddingVertical: 14,
    alignItems: "center"
  },
  modalPrimaryActionDisabled: {
    opacity: 0.45
  },
  modalPrimaryText: {
    color: "#fff3f1",
    fontSize: 14,
    fontWeight: "800"
  },
  lightboxBackdrop: {
    flex: 1,
    backgroundColor: "rgba(0,0,0,0.94)",
    justifyContent: "center",
    paddingTop: TOP_SAFE_SPACING,
    paddingBottom: 24
  },
  lightboxHeader: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    paddingHorizontal: 16,
    marginBottom: 12
  },
  lightboxTime: {
    color: "#f5f7fa",
    fontSize: 15,
    fontWeight: "700"
  },
  lightboxCloseButton: {
    paddingHorizontal: 12,
    paddingVertical: 9,
    borderRadius: 999,
    backgroundColor: "rgba(255,255,255,0.12)"
  },
  lightboxCloseText: {
    color: "#ffffff",
    fontSize: 13,
    fontWeight: "700"
  },
  lightboxImage: {
    flex: 1,
    width: "100%"
  },
  lightboxActions: {
    paddingHorizontal: 16,
    paddingTop: 12
  },
  lightboxKeepButton: {
    backgroundColor: "#214f3e",
    borderRadius: 18,
    paddingVertical: 16,
    alignItems: "center"
  },
  lightboxKeepText: {
    color: "#f6fff9",
    fontSize: 15,
    fontWeight: "800"
  },
  limitedBanner: {
    marginBottom: 8,
    backgroundColor: "#2b2620",
    borderRadius: 14,
    paddingHorizontal: 14,
    paddingVertical: 10
  },
  limitedBannerText: {
    color: "#f2dfc4",
    fontSize: 13,
    marginBottom: 6
  },
  limitedBannerLink: {
    color: "#ffd089",
    fontSize: 13,
    fontWeight: "700"
  }
});
