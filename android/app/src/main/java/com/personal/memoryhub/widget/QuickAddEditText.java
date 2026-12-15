package com.personal.memoryhub.widget;

import android.content.Context;
import android.util.AttributeSet;
import android.view.KeyEvent;

import androidx.appcompat.widget.AppCompatEditText;

/**
 * EditText that notifies a listener on hardware/gesture Back press BEFORE the IME consumes it,
 * so a single Android Back action immediately dismisses the translucent quick-add overlay.
 */
public class QuickAddEditText extends AppCompatEditText {

    private Runnable onBackPreImeListener;

    public QuickAddEditText(Context context) {
        super(context);
    }

    public QuickAddEditText(Context context, AttributeSet attrs) {
        super(context, attrs);
    }

    public QuickAddEditText(Context context, AttributeSet attrs, int defStyleAttr) {
        super(context, attrs, defStyleAttr);
    }

    public void setOnBackPreImeListener(Runnable listener) {
        this.onBackPreImeListener = listener;
    }

    @Override
    public boolean onKeyPreIme(int keyCode, KeyEvent event) {
        if (keyCode == KeyEvent.KEYCODE_BACK && event != null && event.getAction() == KeyEvent.ACTION_UP) {
            if (onBackPreImeListener != null) {
                onBackPreImeListener.run();
                return true;
            }
        }
        return super.onKeyPreIme(keyCode, event);
    }
}
