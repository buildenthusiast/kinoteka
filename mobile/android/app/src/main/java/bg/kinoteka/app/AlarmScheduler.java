package bg.kinoteka.app;

import android.app.AlarmManager;
import android.app.PendingIntent;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.os.Build;

import androidx.core.content.ContextCompat;

import java.util.Calendar;

// Будилник с радио: в зададения час RadioService пуска избраното радио (или звъни, ако няма интернет).
public class AlarmScheduler extends BroadcastReceiver {
    static final String FIRE = "bg.kinoteka.alarm.FIRE";

    static SharedPreferences prefs(Context c) { return c.getSharedPreferences("alarm", Context.MODE_PRIVATE); }
    static String slug(Context c) { return prefs(c).getString("slug", null); }

    // days: битове 0 = понеделник … 6 = неделя; 0 = еднократно
    static void save(Context c, boolean on, int hour, int minute, int days, String slug, String title) {
        prefs(c).edit().putBoolean("on", on).putInt("h", hour).putInt("m", minute).putInt("days", days)
                .putString("slug", slug).putString("title", title).apply();
        scheduleNext(c);
    }

    private static PendingIntent pi(Context c) {
        Intent i = new Intent(c, AlarmScheduler.class).setAction(FIRE);
        return PendingIntent.getBroadcast(c, 7, i, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
    }

    // следващото звънене (милисекунди) или 0
    static long next(Context c) {
        SharedPreferences p = prefs(c);
        if (!p.getBoolean("on", false)) return 0;
        int h = p.getInt("h", 7), m = p.getInt("m", 0), days = p.getInt("days", 0);
        Calendar now = Calendar.getInstance();
        Calendar t = (Calendar) now.clone();
        t.set(Calendar.HOUR_OF_DAY, h); t.set(Calendar.MINUTE, m); t.set(Calendar.SECOND, 0); t.set(Calendar.MILLISECOND, 0);
        for (int i = 0; i < 8; i++) {
            if (t.after(now)) {
                int dow = (t.get(Calendar.DAY_OF_WEEK) + 5) % 7;   // понеделник = 0
                if (days == 0 || (days & (1 << dow)) != 0) return t.getTimeInMillis();
            }
            t.add(Calendar.DAY_OF_MONTH, 1);
        }
        return 0;
    }

    static long scheduleNext(Context c) {
        AlarmManager am = (AlarmManager) c.getSystemService(Context.ALARM_SERVICE);
        if (am == null) return 0;
        am.cancel(pi(c));
        long at = next(c);
        if (at == 0) return 0;
        Intent open = new Intent(c, MainActivity.class).setFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        PendingIntent show = PendingIntent.getActivity(c, 8, open, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
        try {
            if (Build.VERSION.SDK_INT < 31 || am.canScheduleExactAlarms()) am.setAlarmClock(new AlarmManager.AlarmClockInfo(at, show), pi(c));
            else am.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, at, pi(c));
        } catch (SecurityException e) {
            am.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, at, pi(c));
        }
        return at;
    }

    @Override
    public void onReceive(Context c, Intent intent) {
        String a = intent.getAction();
        if (FIRE.equals(a)) {
            SharedPreferences p = prefs(c);
            if (p.getInt("days", 0) == 0) p.edit().putBoolean("on", false).apply();   // еднократен — изключва се
            Intent i = new Intent(c, RadioService.class).setAction(RadioService.ACTION_ALARM);
            try { ContextCompat.startForegroundService(c, i); } catch (Exception ignored) { }
        } else {
            scheduleNext(c);   // след рестарт, обновяване или смяна на часа
        }
    }
}
