package com.getcapacitor.myapp;

import static org.junit.Assert.*;

import org.junit.Test;

/**
 * Example local unit test, which will execute on the development machine (host).
 *
 * This source-set runs on the JVM, so it is appropriate for deterministic
 * logic that does not require an Android device, framework, or WebView.
 *
 * @see <a href="http://d.android.com/tools/testing">Testing documentation</a>
 */
public class ExampleUnitTest {

    /**
     * Verifies the sample assertion and demonstrates the JUnit test entry point.
     * Gradle discovers this method through {@link Test}; it has no inputs or
     * return value and reports failure by throwing an assertion error.
     */
    @Test
    public void addition_isCorrect() throws Exception {
        assertEquals(4, 2 + 2);
    }
}
