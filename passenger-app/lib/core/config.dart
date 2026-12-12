/// Where the app finds the BusMate backend.
///
/// Default: the online backend on Render, so the app works on any network (mobile data too).
/// If your Render address is different, change [productionApiUrl] once, or override when building:
///   flutter run --dart-define=API_URL=http://192.168.1.7:4000   (laptop backend on the same Wi-Fi)
///   flutter build apk --release                                    (uses productionApiUrl)
class AppConfig {
  static const String productionApiUrl = 'https://busmate-api.onrender.com';
  static const String apiUrl = String.fromEnvironment('API_URL', defaultValue: productionApiUrl);

  /// Public web page that shows a shared trip (admin portal, no login): `<shareBaseUrl>/share/<token>`.
  /// Override with --dart-define=SHARE_URL=https://your-portal.example.com
  static const String productionShareUrl = 'https://busmate-college.vercel.app';
  static const String shareBaseUrl = String.fromEnvironment('SHARE_URL', defaultValue: productionShareUrl);

  /// A live position older than this is shown as "Estimated" (bus in a low network area).
  static const Duration estimatedAfter = Duration(seconds: 100);

  /// While the passenger is on board, the phone sends its location this often (app in foreground only).
  static const Duration onboardLocationEvery = Duration(seconds: 45);
}
