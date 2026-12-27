import 'dart:math' as math;

import 'package:flutter/material.dart';

import '../theme/app_theme.dart';

// The BusMate look: things you can press stand up from the page like real keys, numbers sit on
// split flaps like the board in a bus stand, and a 3D bus drives in. Everything here animates once
// and then rests (no endless loops), so it costs no battery and never distracts a driver.

bool _still(BuildContext context) => MediaQuery.maybeDisableAnimationsOf(context) ?? false;

/// Button / card shape with a thick lower edge, so it looks raised. [depth] shrinks when pressed.
class KeyBorder extends OutlinedBorder {
  const KeyBorder({super.side, this.radius = 16, this.depth = 4, this.edge = const Color(0x42000000), this.shine = 0.22});
  final double radius;
  final double depth;
  final Color edge;
  final double shine;

  RRect _rr(Rect r) => RRect.fromRectAndRadius(r, Radius.circular(radius));

  @override
  KeyBorder copyWith({BorderSide? side}) => KeyBorder(side: side ?? this.side, radius: radius, depth: depth, edge: edge, shine: shine);
  @override
  KeyBorder scale(double t) => KeyBorder(side: side.scale(t), radius: radius * t, depth: depth * t, edge: edge, shine: shine);

  @override
  ShapeBorder? lerpFrom(ShapeBorder? a, double t) => a is KeyBorder ? _lerp(a, this, t) : super.lerpFrom(a, t);
  @override
  ShapeBorder? lerpTo(ShapeBorder? b, double t) => b is KeyBorder ? _lerp(this, b, t) : super.lerpTo(b, t);

  static KeyBorder _lerp(KeyBorder a, KeyBorder b, double t) => KeyBorder(
        side: BorderSide.lerp(a.side, b.side, t),
        radius: a.radius + (b.radius - a.radius) * t,
        depth: a.depth + (b.depth - a.depth) * t,
        edge: Color.lerp(a.edge, b.edge, t)!,
        shine: a.shine + (b.shine - a.shine) * t,
      );

  @override
  Path getInnerPath(Rect rect, {TextDirection? textDirection}) => Path()..addRRect(_rr(rect).deflate(side.strokeInset));
  @override
  Path getOuterPath(Rect rect, {TextDirection? textDirection}) => Path()..addRRect(_rr(rect));

  @override
  void paint(Canvas canvas, Rect rect, {TextDirection? textDirection}) {
    final outer = Path()..addRRect(_rr(rect));
    if (depth > 0) {
      final face = Path()..addRRect(_rr(Rect.fromLTRB(rect.left, rect.top, rect.right, rect.bottom - depth)));
      canvas.drawPath(Path.combine(PathOperation.difference, outer, face), Paint()..color = edge);
    }
    if (shine > 0) {
      canvas.save();
      canvas.clipPath(outer);
      canvas.drawRRect(
        _rr(rect).deflate(0.75),
        Paint()
          ..style = PaintingStyle.stroke
          ..strokeWidth = 1.5
          ..shader = LinearGradient(
            begin: Alignment.topCenter,
            end: Alignment.center,
            colors: [Colors.white.withValues(alpha: shine), Colors.white.withValues(alpha: 0)],
          ).createShader(rect),
      );
      canvas.restore();
    }
    if (side.style != BorderStyle.none && side.width > 0) {
      canvas.drawRRect(_rr(rect).deflate(side.width / 2), side.toPaint());
    }
  }

  @override
  bool operator ==(Object other) =>
      other is KeyBorder && other.side == side && other.radius == radius && other.depth == depth && other.edge == edge && other.shine == shine;
  @override
  int get hashCode => Object.hash(side, radius, depth, edge, shine);
}

/// Raised shape for theme buttons: stands [depth] px up, goes down when pressed, flat when disabled.
WidgetStateProperty<OutlinedBorder> keyShape({double radius = 16, double depth = 5, BorderSide side = BorderSide.none, Color edge = const Color(0x42000000), double shine = 0.22}) =>
    WidgetStateProperty.resolveWith((s) => KeyBorder(
          side: side,
          radius: radius,
          depth: s.contains(WidgetState.disabled) ? 0 : (s.contains(WidgetState.pressed) ? 1 : depth),
          edge: edge,
          shine: s.contains(WidgetState.disabled) ? 0 : shine,
        ));

/// The label follows the key down when it is pressed.
Widget keyLabel(BuildContext context, Set<WidgetState> s, Widget? child) => AnimatedPadding(
      duration: const Duration(milliseconds: 90),
      padding: EdgeInsets.only(bottom: s.contains(WidgetState.pressed) ? 0 : 3, top: s.contains(WidgetState.pressed) ? 3 : 0),
      child: child,
    );

/// A card that leans under the finger and settles back when released.
class Tilt extends StatefulWidget {
  const Tilt({super.key, required this.child, this.max = 0.10});
  final Widget child;

  /// Largest lean, in radians.
  final double max;

  @override
  State<Tilt> createState() => _TiltState();
}

class _TiltState extends State<Tilt> {
  Offset _t = Offset.zero;

  void _lean(Offset local) {
    final size = context.size;
    if (size == null || size.isEmpty || _still(context)) return;
    setState(() => _t = Offset((local.dx / size.width - 0.5).clamp(-0.5, 0.5), (local.dy / size.height - 0.5).clamp(-0.5, 0.5)));
  }

  void _rest() {
    if (mounted && _t != Offset.zero) setState(() => _t = Offset.zero);
  }

  @override
  Widget build(BuildContext context) {
    // Listener only watches the finger: taps and scrolling inside the card work as usual.
    return Listener(
      onPointerDown: (e) => _lean(e.localPosition),
      onPointerMove: (e) => _lean(e.localPosition),
      onPointerUp: (_) => _rest(),
      onPointerCancel: (_) => _rest(),
      child: TweenAnimationBuilder<Offset>(
        tween: Tween<Offset>(end: _t),
        duration: const Duration(milliseconds: 220),
        curve: Curves.easeOutCubic,
        builder: (context, t, child) => Transform(
          alignment: Alignment.center,
          transform: Matrix4.identity()
            ..setEntry(3, 2, 0.0012)
            ..rotateX(-t.dy * 2 * widget.max)
            ..rotateY(t.dx * 2 * widget.max),
          child: child,
        ),
        child: widget.child,
      ),
    );
  }
}

/// Text on split flaps ("10:45", "12"). A character flips over only when it changes.
class FlapText extends StatelessWidget {
  const FlapText(this.text, {super.key, this.size = 26, this.color = const Color(0xFFFFD35C)});
  final String text;
  final double size;
  final Color color;

  @override
  Widget build(BuildContext context) {
    final chars = text.split('');
    return Semantics(
      label: text,
      excludeSemantics: true,
      child: FittedBox(
        fit: BoxFit.scaleDown,
        alignment: Alignment.centerLeft,
        child: Row(mainAxisSize: MainAxisSize.min, children: [
          for (var i = 0; i < chars.length; i++)
            if (chars[i] == ' ') SizedBox(width: size * 0.28) else _Flap(char: chars[i], size: size, color: color, index: i),
        ]),
      ),
    );
  }
}

class _Flap extends StatelessWidget {
  const _Flap({required this.char, required this.size, required this.color, required this.index});
  final String char;
  final double size;
  final Color color;
  final int index;

  @override
  Widget build(BuildContext context) {
    final narrow = char == ':' || char == '.';
    final wide = char == 'M' || char == 'W';
    return Container(
      width: size * (narrow ? 0.42 : wide ? 0.98 : 0.78),
      height: size * 1.34,
      margin: EdgeInsets.only(right: size * 0.07),
      decoration: BoxDecoration(
        borderRadius: BorderRadius.circular(size * 0.18),
        gradient: const LinearGradient(begin: Alignment.topCenter, end: Alignment.bottomCenter, stops: [0, 0.5, 0.5, 1], colors: [
          Color(0xFF22304F),
          Color(0xFF1A2540),
          Color(0xFF0B1120),
          Color(0xFF10182B),
        ]),
        boxShadow: [BoxShadow(color: const Color(0xFF04070F), offset: Offset(0, size * 0.08))],
      ),
      child: Stack(alignment: Alignment.center, children: [
        AnimatedSwitcher(
          duration: _still(context) ? Duration.zero : Duration(milliseconds: 360 + 50 * math.min(index, 6)),
          switchInCurve: Curves.easeOutBack,
          switchOutCurve: const Threshold(0.01),
          transitionBuilder: (child, a) => AnimatedBuilder(
            animation: a,
            builder: (context, c) => Transform(
              alignment: Alignment.center,
              transform: Matrix4.identity()
                ..setEntry(3, 2, 0.006)
                ..rotateX((1 - a.value) * math.pi / 2),
              child: c,
            ),
            child: child,
          ),
          child: Text(char,
              key: ValueKey(char),
              textScaler: TextScaler.noScaling,
              style: TextStyle(color: color, fontSize: size, height: 1, fontWeight: FontWeight.w800, fontFeatures: const [FontFeature.tabularFigures()])),
        ),
        Container(height: 1, color: const Color(0xB3000000)),
      ]),
    );
  }
}

/// A 3D bus that drives in and stops. Drag it sideways to turn it round.
class BusScene extends StatefulWidget {
  const BusScene({super.key, this.label = 'BUSMATE', this.height = 150, this.radius = 22, this.child});

  /// Painted on the bus's number board (e.g. "200").
  final String label;
  final double height;
  final double radius;

  /// Shown over the sky, top left.
  final Widget? child;

  @override
  State<BusScene> createState() => _BusSceneState();
}

class _BusSceneState extends State<BusScene> with SingleTickerProviderStateMixin {
  late final AnimationController _c = AnimationController(vsync: this, duration: const Duration(milliseconds: 2200));
  double _turn = 0;

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    if (_c.status != AnimationStatus.dismissed) return;
    if (_still(context)) {
      _c.value = 1;
    } else {
      _c.forward();
    }
  }

  @override
  void dispose() {
    _c.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    return Semantics(
      label: 'BusMate bus',
      child: ClipRRect(
        borderRadius: BorderRadius.circular(widget.radius),
        child: SizedBox(
          height: widget.height,
          child: Stack(children: [
            Positioned.fill(
              child: GestureDetector(
                onHorizontalDragUpdate: (d) => setState(() => _turn = (_turn + d.delta.dx * 0.012).clamp(-1.0, 0.75)),
                child: RepaintBoundary(
                  child: AnimatedBuilder(
                    animation: _c,
                    builder: (context, _) => CustomPaint(painter: _BusPainter(t: Curves.easeOutCubic.transform(_c.value), turn: _turn, label: widget.label)),
                  ),
                ),
              ),
            ),
            if (widget.child != null) Positioned(left: 16, right: 16, top: 14, child: IgnorePointer(child: widget.child!)),
          ]),
        ),
      ),
    );
  }
}

class _V {
  const _V(this.x, this.y, this.z);
  final double x, y, z;
}

class _BusPainter extends CustomPainter {
  _BusPainter({required this.t, required this.turn, required this.label});
  final double t; // 0 = far away on the left, 1 = stopped
  final double turn;
  final String label;

  @override
  void paint(Canvas canvas, Size size) {
    final w = size.width, h = size.height;
    final horizon = h * 0.56;
    // Dusk sky, ground and road.
    canvas.drawRect(
        Rect.fromLTWH(0, 0, w, horizon),
        Paint()
          ..shader = const LinearGradient(begin: Alignment.topCenter, end: Alignment.bottomCenter, colors: [Color(0xFF0C1322), Color(0xFF2B3B63), Color(0xFF6B5A5A)], stops: [0, 0.7, 1])
              .createShader(Rect.fromLTWH(0, 0, w, horizon)));
    canvas.drawRect(Rect.fromLTWH(0, horizon, w, h - horizon), Paint()..color = const Color(0xFF141D31));
    // Far buildings slide past while the bus arrives.
    final city = Paint()..color = const Color(0xFF18223A);
    for (var i = 0; i < 16; i++) {
      final bw = 26.0 + (i * 37 % 23);
      final x = i * 46.0 - 60 - t * 46;
      final bh = 12.0 + (i * 53 % 29);
      canvas.drawRect(Rect.fromLTWH(x, horizon - bh, bw, bh), city);
    }
    canvas.drawRect(Rect.fromLTWH(0, horizon, w, 2), Paint()..color = BrandColors.amber.withValues(alpha: 0.75));
    final dash = Paint()..color = Colors.white.withValues(alpha: 0.8);
    final y = h * 0.93;
    for (var i = -2; i < 12; i++) {
      final x = i * 74.0 - ((t * 420) % 74);
      canvas.drawPath(Path()..addPolygon([Offset(x + 6, y - 3), Offset(x + 44, y - 3), Offset(x + 40, y + 2), Offset(x, y + 2)], true), dash);
    }

    // ---- bus: 10 long (x), 3 wide (z), 3.2 high (y) ----
    final yaw = -0.62 + turn;
    const pitch = 0.20;
    final cy = math.cos(yaw), sy = math.sin(yaw), cp = math.cos(pitch), sp = math.sin(pitch);
    final scale = h * 0.128;
    final ox = w * 0.66 - (1 - t) * w * 1.05;
    final oy = h * 0.60 + math.sin(t * 40) * (1 - t) * 2;
    Offset p(_V v) {
      final x1 = v.x * cy + v.z * sy, z1 = -v.x * sy + v.z * cy;
      final y2 = v.y * cp - z1 * sp, z2 = v.y * sp + z1 * cp;
      final k = 26 / (26 - z2); // gentle perspective
      return Offset(ox + x1 * scale * k, oy - y2 * scale * k);
    }

    Path quad(_V a, _V b, _V c, _V d) => Path()..addPolygon([p(a), p(b), p(c), p(d)], true);
    const l = 5.0, hh = 1.6, d = 1.5;
    // Shadow on the road.
    canvas.drawPath(quad(const _V(-l - .2, -hh - .55, d + .5), const _V(l + .3, -hh - .55, d + .5), const _V(l + .3, -hh - .55, -d), const _V(-l - .2, -hh - .55, -d)),
        Paint()..color = Colors.black.withValues(alpha: 0.45)..maskFilter = const MaskFilter.blur(BlurStyle.normal, 5));

    bool facing(_V a, _V b, _V c) {
      final q = p(a), r = p(b), s = p(c);
      return (r.dx - q.dx) * (s.dy - q.dy) - (r.dy - q.dy) * (s.dx - q.dx) > 0;
    }

    Path wheel(double x, double z, double r) {
      final pts = <Offset>[for (var i = 0; i < 22; i++) p(_V(x + math.cos(i * math.pi / 11) * r, -hh + math.sin(i * math.pi / 11) * r, z))];
      return Path()..addPolygon(pts, true);
    }

    final glass = Paint()..color = const Color(0xFF16213C);
    final glow = Paint()..color = const Color(0xFFFFE9A8);
    // Roof (always seen from above).
    canvas.drawPath(quad(const _V(-l, hh, d), const _V(l, hh, d), const _V(l, hh, -d), const _V(-l, hh, -d)), Paint()..color = const Color(0xFFFFD96B));
    canvas.drawPath(quad(const _V(-2.6, hh + .02, .7), const _V(1.4, hh + .02, .7), const _V(1.4, hh + .02, -.7), const _V(-2.6, hh + .02, -.7)), Paint()..color = const Color(0xFFE9B72B));

    // Near side (z = +d) or far side when turned round.
    for (final z in [d, -d]) {
      final near = z > 0 ? facing(const _V(-l, hh, d), const _V(l, hh, d), const _V(l, -hh, d)) : facing(const _V(l, hh, -d), const _V(-l, hh, -d), const _V(-l, -hh, -d));
      if (!near) continue;
      canvas.drawPath(quad(_V(-l, hh, z), _V(l, hh, z), _V(l, -hh, z), _V(-l, -hh, z)), Paint()..color = BrandColors.amber);
      canvas.drawPath(quad(_V(-l, -.35, z), _V(l, -.35, z), _V(l, -.75, z), _V(-l, -.75, z)), Paint()..color = const Color(0xFF0C1322));
      canvas.drawPath(quad(_V(-l, -1.25, z), _V(l, -1.25, z), _V(l, -hh, z), _V(-l, -hh, z)), Paint()..color = const Color(0xFFB98300));
      for (var i = 0; i < 6; i++) {
        final x = -4.6 + i * 1.32;
        canvas.drawPath(quad(_V(x, 1.15, z), _V(x + 1.08, 1.15, z), _V(x + 1.08, .05, z), _V(x, .05, z)), i == 1 || i == 4 ? glow : glass);
      }
      canvas.drawPath(quad(_V(3.45, 1.15, z), _V(4.6, 1.15, z), _V(4.6, -1.3, z), _V(3.45, -1.3, z)), glass); // door
      for (final x in [-3.0, 2.5]) {
        canvas.drawPath(wheel(x, z, .78), Paint()..color = const Color(0xFF05080F));
        canvas.drawPath(wheel(x, z, .40), Paint()..color = const Color(0xFF94A3BF));
      }
    }
    // Front (x = +l) with the number board, or the back.
    if (facing(const _V(l, hh, d), const _V(l, hh, -d), const _V(l, -hh, -d))) {
      canvas.drawPath(quad(const _V(l, hh, d), const _V(l, hh, -d), const _V(l, -hh, -d), const _V(l, -hh, d)), Paint()..color = const Color(0xFFDDA000));
      canvas.drawPath(quad(const _V(l, .85, 1.3), const _V(l, .85, -1.3), const _V(l, -.45, -1.3), const _V(l, -.45, 1.3)), Paint()..color = const Color(0xFF22335A));
      final board = [const _V(l, 1.5, 1.25), const _V(l, 1.5, -1.25), const _V(l, .95, -1.25), const _V(l, .95, 1.25)];
      canvas.drawPath(quad(board[0], board[1], board[2], board[3]), Paint()..color = const Color(0xFF05080F));
      _textOn(canvas, p(board[0]), p(board[1]), p(board[3]));
      for (final z in [1.05, -1.05]) {
        final c = p(_V(l, -1.0, z));
        canvas.drawCircle(c, scale * .55, Paint()..color = const Color(0x55FFE9A8)..maskFilter = MaskFilter.blur(BlurStyle.normal, scale * .3));
        canvas.drawCircle(c, scale * .2, glow);
      }
    } else if (facing(const _V(-l, hh, -d), const _V(-l, hh, d), const _V(-l, -hh, d))) {
      canvas.drawPath(quad(const _V(-l, hh, -d), const _V(-l, hh, d), const _V(-l, -hh, d), const _V(-l, -hh, -d)), Paint()..color = const Color(0xFFCC9200));
      canvas.drawPath(quad(const _V(-l, 1.1, -1.1), const _V(-l, 1.1, 1.1), const _V(-l, 0, 1.1), const _V(-l, 0, -1.1)), glass);
    }
  }

  /// Draws [label] inside the slanted board given by its top-left, top-right and bottom-left corners.
  void _textOn(Canvas canvas, Offset tl, Offset tr, Offset bl) {
    final tp = TextPainter(
      text: TextSpan(text: label, style: const TextStyle(color: Color(0xFFFFC21A), fontSize: 40, fontWeight: FontWeight.w900, height: 1)),
      textDirection: TextDirection.ltr,
      maxLines: 1,
    )..layout();
    if (tp.width == 0) return;
    const boardW = 200.0, boardH = 50.0;
    final u = (tr - tl) / boardW, v = (bl - tl) / boardH;
    canvas.save();
    canvas.transform((Matrix4.identity()
          ..setEntry(0, 0, u.dx)
          ..setEntry(1, 0, u.dy)
          ..setEntry(0, 1, v.dx)
          ..setEntry(1, 1, v.dy)
          ..setEntry(0, 3, tl.dx)
          ..setEntry(1, 3, tl.dy))
        .storage);
    final s = math.min(1.0, (boardW - 16) / tp.width);
    canvas.translate((boardW - tp.width * s) / 2, (boardH - tp.height * s) / 2);
    canvas.scale(s);
    tp.paint(canvas, Offset.zero);
    canvas.restore();
    tp.dispose();
  }

  @override
  bool shouldRepaint(_BusPainter old) => old.t != t || old.turn != turn || old.label != label;
}

DateTime _lastPush = DateTime.fromMillisecondsSinceEpoch(0);

/// Opens a screen once: a second tap within 0.7 s is ignored, so a double tap never opens two.
Future<T?> pushOnce<T>(BuildContext context, Widget screen) async {
  final now = DateTime.now();
  if (now.difference(_lastPush) < const Duration(milliseconds: 700)) return null;
  _lastPush = now;
  return Navigator.of(context).push<T>(MaterialPageRoute<T>(builder: (_) => screen));
}
