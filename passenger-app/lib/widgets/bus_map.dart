import 'dart:math' as math;

import 'package:flutter/material.dart';
import 'package:google_maps_flutter/google_maps_flutter.dart';
import 'package:provider/provider.dart';

import '../models/models.dart';
import '../providers/passenger_provider.dart';
import '../theme/app_theme.dart';
import '../utils/map_icons.dart';

/// Live Google map of one bus: road route line (in the trip's direction), numbered stops in
/// travel order, the passenger's boarding / destination stops, and a bus marker that glides
/// smoothly between positions.
class BusMapView extends StatefulWidget {
  const BusMapView({
    super.key,
    required this.busId,
    this.boardingStopId,
    this.destinationStopId,
    this.bottomPadding = 0,
    this.topPadding = 0,
    this.controlsBottom = 16,
  });

  final int busId;
  final int? boardingStopId;
  final int? destinationStopId;

  /// Space covered by UI at the bottom (keeps Google logo and camera fits visible).
  final double bottomPadding;
  final double topPadding;

  /// Distance of the floating map buttons from the bottom edge.
  final double controlsBottom;

  @override
  State<BusMapView> createState() => _BusMapViewState();
}

class _BusMapViewState extends State<BusMapView> with SingleTickerProviderStateMixin {
  GoogleMapController? _map;
  BitmapDescriptor? _busIcon;
  final Map<String, BitmapDescriptor> _stopIcons = {};
  final Set<String> _stopIconsBuilding = {};
  late final AnimationController _anim;
  late final PassengerProvider _provider;
  LatLng? _from;
  LatLng? _to;
  LatLng? _shown;
  DateTime? _lastAnimatedFor;
  bool _followBus = true;
  bool _fitted = false;

  @override
  void initState() {
    super.initState();
    _provider = context.read<PassengerProvider>();
    _anim = AnimationController(vsync: this, duration: const Duration(milliseconds: 1500))
      ..addListener(() {
        if (_from == null || _to == null) return;
        final t = Curves.easeInOut.transform(_anim.value);
        setState(() => _shown = LatLng(
              _from!.latitude + (_to!.latitude - _from!.latitude) * t,
              _from!.longitude + (_to!.longitude - _from!.longitude) * t,
            ));
      });
    buildBusIcon().then((icon) {
      if (mounted) setState(() => _busIcon = icon);
    }).catchError((Object _) {});
    _provider.addListener(_onUpdate);
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (mounted) _onUpdate();
    });
  }

  bool _isMine(int id) => id == widget.boardingStopId || id == widget.destinationStopId;

  static String _iconKey(StopInfo s, bool mine) => '${s.order}:$mine';

  void _ensureStopIcons(BusLive s) {
    for (final stop in s.travelStops) {
      final mine = _isMine(stop.id);
      final key = _iconKey(stop, mine);
      if (_stopIcons.containsKey(key) || !_stopIconsBuilding.add(key)) continue;
      buildStopIcon(stop.order, mine: mine).then((icon) {
        _stopIcons[key] = icon;
        if (mounted) setState(() {});
      }).catchError((Object _) {});
    }
  }

  void _onUpdate() {
    if (!mounted) return;
    final s = _provider.liveFor(widget.busId);
    if (s == null) return;
    _ensureStopIcons(s);
    final loc = s.location;
    if (!s.running) {
      if (_shown != null) setState(() => _shown = null);
      return;
    }
    if (loc == null || _lastAnimatedFor == loc.timestamp) return;
    _lastAnimatedFor = loc.timestamp;
    final target = LatLng(loc.latitude, loc.longitude);
    if (_shown == null) {
      setState(() => _shown = target);
    } else {
      _from = _shown;
      _to = target;
      _anim.forward(from: 0);
    }
    if (_followBus) _map?.animateCamera(CameraUpdate.newLatLng(target));
  }

  @override
  void dispose() {
    _provider.removeListener(_onUpdate);
    _anim.dispose();
    super.dispose();
  }

  /// Road line from the backend (route path, stored UP), drawn in the trip's travel direction.
  List<LatLng> _routePoints(BusLive? s) {
    final r = s?.route;
    if (s == null || r == null) return const [];
    final pts = (r.path != null && r.path!.length >= 2)
        ? r.path!.map((p) => LatLng(p[0], p[1])).toList()
        : r.stops.map((st) => LatLng(st.latitude, st.longitude)).toList();
    return s.direction == dirDown ? pts.reversed.toList() : pts;
  }

  Future<void> _fit(List<LatLng> pts) async {
    if (_map == null || pts.isEmpty) return;
    if (pts.length == 1) {
      await _map!.animateCamera(CameraUpdate.newLatLngZoom(pts.first, 15));
      return;
    }
    double minLat = pts.first.latitude, maxLat = minLat, minLng = pts.first.longitude, maxLng = minLng;
    for (final p in pts) {
      minLat = math.min(minLat, p.latitude);
      maxLat = math.max(maxLat, p.latitude);
      minLng = math.min(minLng, p.longitude);
      maxLng = math.max(maxLng, p.longitude);
    }
    if (minLat == maxLat && minLng == maxLng) return;
    await _map!.animateCamera(CameraUpdate.newLatLngBounds(
      LatLngBounds(southwest: LatLng(minLat, minLng), northeast: LatLng(maxLat, maxLng)),
      50,
    ));
  }

  @override
  Widget build(BuildContext context) {
    final p = context.watch<PassengerProvider>();
    final s = p.liveFor(widget.busId);
    final pts = _routePoints(s);
    final stops = s?.travelStops ?? const <StopInfo>[];
    StopInfo? myStop;
    for (final st in stops) {
      if (st.id == widget.destinationStopId) myStop = st;
    }
    if (myStop == null) {
      for (final st in stops) {
        if (st.id == widget.boardingStopId) myStop = st;
      }
    }
    final focusStop = myStop;
    final running = s?.running ?? false;
    final ts = s?.tripStart;
    final start = running && ts != null && ts.length >= 2 ? LatLng(ts[0], ts[1]) : null;
    final nextStopId = s?.eta?.nextStop?.stopId;

    // First time the route is known: show it all (unless the bus is already on the map).
    if (!_fitted && _map != null && pts.isNotEmpty && _shown == null) {
      _fitted = true;
      WidgetsBinding.instance.addPostFrameCallback((_) => _fit(pts));
    }

    String? snippetFor(StopInfo st) {
      if (st.id == widget.destinationStopId) return 'Your destination';
      if (st.id == widget.boardingStopId) return 'Your boarding stop';
      if (st.id == nextStopId) return 'Next stop';
      return null;
    }

    final markers = <Marker>{
      for (final st in stops)
        () {
          final mine = _isMine(st.id);
          final icon = _stopIcons[_iconKey(st, mine)];
          return Marker(
            markerId: MarkerId('stop_${st.id}'),
            position: LatLng(st.latitude, st.longitude),
            icon: icon ?? BitmapDescriptor.defaultMarkerWithHue(mine ? BitmapDescriptor.hueOrange : BitmapDescriptor.hueAzure),
            anchor: icon != null ? const Offset(0.5, 0.5) : const Offset(0.5, 1),
            infoWindow: InfoWindow(title: '${st.order}. ${st.name}', snippet: snippetFor(st)),
            zIndexInt: mine ? 3 : (st.id == nextStopId ? 2 : 1),
          );
        }(),
      if (start != null)
        Marker(
          markerId: const MarkerId('trip_start'),
          position: start,
          icon: BitmapDescriptor.defaultMarkerWithHue(BitmapDescriptor.hueGreen),
          zIndexInt: 4,
          infoWindow: const InfoWindow(title: 'Bus started here'),
        ),
      if (_shown != null && running)
        Marker(
          markerId: const MarkerId('bus'),
          position: _shown!,
          icon: _busIcon ?? BitmapDescriptor.defaultMarkerWithHue(BitmapDescriptor.hueYellow),
          rotation: s?.location?.heading ?? 0,
          flat: _busIcon != null,
          anchor: _busIcon != null ? const Offset(0.5, 0.5) : const Offset(0.5, 1),
          zIndexInt: 10,
          infoWindow: InfoWindow(
            title: s?.busNumber ?? 'Bus',
            snippet: (s?.isSimulation ?? false) ? 'DEMO / SIMULATION' : ((s?.estimated ?? false) ? 'Last known position' : null),
          ),
        ),
    };

    final initial = _shown ?? (pts.isNotEmpty ? pts.first : const LatLng(13.0827, 80.2707));

    return Stack(children: [
      GoogleMap(
        initialCameraPosition: CameraPosition(target: initial, zoom: 13),
        markers: markers,
        polylines: {
          if (pts.length >= 2) ...{
            // Soft outline under the route for contrast on any map style.
            Polyline(polylineId: const PolylineId('route_shadow'), points: pts, color: BrandColors.ink.withValues(alpha: 0.35), width: 10, zIndex: 1),
            Polyline(polylineId: const PolylineId('route'), points: pts, color: BrandColors.amber, width: 6, zIndex: 2),
          },
        },
        circles: {
          if (focusStop != null)
            Circle(
              circleId: const CircleId('my_stop'),
              center: LatLng(focusStop.latitude, focusStop.longitude),
              radius: focusStop.radius.toDouble(),
              strokeWidth: 2,
              strokeColor: BrandColors.amber,
              fillColor: BrandColors.amber.withValues(alpha: 0.15),
            ),
        },
        zoomControlsEnabled: false,
        myLocationButtonEnabled: false,
        compassEnabled: false,
        mapToolbarEnabled: false,
        padding: EdgeInsets.only(bottom: widget.bottomPadding, top: widget.topPadding),
        onMapCreated: (c) {
          _map = c;
          if (_shown != null) {
            c.moveCamera(CameraUpdate.newLatLngZoom(_shown!, 15));
          } else if (pts.isNotEmpty) {
            _fitted = true;
            _fit(pts);
          }
        },
        onTap: (_) => setState(() => _followBus = false),
      ),
      Positioned(
        right: 12,
        bottom: widget.controlsBottom,
        child: Column(children: [
          _MapButton(
            icon: Icons.directions_bus_rounded,
            tooltip: 'Follow bus',
            active: _followBus && _shown != null,
            onTap: _shown == null
                ? null
                : () {
                    setState(() => _followBus = true);
                    _map?.animateCamera(CameraUpdate.newLatLngZoom(_shown!, 16));
                  },
          ),
          const SizedBox(height: 8),
          _MapButton(
            icon: Icons.person_pin_circle_rounded,
            tooltip: 'My stop',
            onTap: focusStop == null
                ? null
                : () {
                    setState(() => _followBus = false);
                    _map?.animateCamera(CameraUpdate.newLatLngZoom(LatLng(focusStop.latitude, focusStop.longitude), 16));
                  },
          ),
          const SizedBox(height: 8),
          _MapButton(
            icon: Icons.route_rounded,
            tooltip: 'Whole route',
            onTap: () {
              setState(() => _followBus = false);
              _fit([...pts, if (_shown != null) _shown!]);
            },
          ),
        ]),
      ),
    ]);
  }
}

class _MapButton extends StatelessWidget {
  const _MapButton({required this.icon, required this.tooltip, this.onTap, this.active = false});
  final IconData icon;
  final String tooltip;
  final VoidCallback? onTap;
  final bool active;

  @override
  Widget build(BuildContext context) {
    final pal = Palette.of(context);
    return DecoratedBox(
      decoration: BoxDecoration(borderRadius: BorderRadius.circular(14), boxShadow: pal.floatShadow),
      child: Material(
        color: active ? BrandColors.amber : pal.card,
        clipBehavior: Clip.antiAlias,
        shape: RoundedRectangleBorder(
          borderRadius: BorderRadius.circular(14),
          side: BorderSide(color: active ? BrandColors.amber : pal.line),
        ),
        child: SizedBox(
          width: 44,
          height: 44,
          child: IconButton(
            tooltip: tooltip,
            padding: EdgeInsets.zero,
            iconSize: 20,
            onPressed: onTap,
            icon: Icon(icon, color: active ? BrandColors.ink : (onTap == null ? pal.muted.withValues(alpha: 0.5) : pal.text)),
          ),
        ),
      ),
    );
  }
}
