package com.aimanager.demo

import android.os.Bundle
import androidx.appcompat.app.AppCompatActivity
import android.widget.Button
import android.widget.TextView

class MainActivity : AppCompatActivity() {
    private var clickCount = 0

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContentView(R.layout.activity_main)

        val statusText = findViewById<TextView>(R.id.tv_status)
        val syncButton = findViewById<Button>(R.id.btn_sync_workspace)

        syncButton.setOnClickListener {
            clickCount++
            statusText.text = "Synced $clickCount times"
        }
    }
}
