LOCAL_PATH := $(call my-dir)

include $(CLEAR_VARS)
LOCAL_MODULE := baotvbox_abi
LOCAL_SRC_FILES := baotvbox_abi.c
include $(BUILD_SHARED_LIBRARY)
